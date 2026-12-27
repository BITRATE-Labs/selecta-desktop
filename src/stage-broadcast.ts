import { frameGate, videoRates } from "./stage-delivery.ts";

/** Only the private WebView2 that draws Program gets this bridge. The page
 * receives an encoder format and a generation number, never a destination. */
export type StreamBridge = {
  addEventListener?: (
    name: "message",
    fn: (event: MessageEvent) => void,
  ) => void;
  postMessage: (message: string) => void;
};

function base64(bytes: Uint8Array) {
  const build = bytes as Uint8Array & { toBase64?: () => string };
  if (build.toBase64) return build.toBase64();
  let text = "";
  for (let i = 0; i < bytes.length; i += 8192) {
    text += String.fromCharCode(...bytes.subarray(i, i + 8192));
  }
  return btoa(text);
}

function config(kbps: number): VideoEncoderConfig {
  const full = kbps === 5000;
  return {
    codec: full ? "avc1.640028" : "avc1.64001f",
    width: full ? 1920 : 1280,
    height: full ? 1080 : 720,
    framerate: 30,
    bitrate: kbps * 1000,
    bitrateMode: "constant",
    hardwareAcceleration: "prefer-hardware",
    latencyMode: "realtime",
    avc: { format: "avc" },
  };
}

// The capture and the acknowledgement both use the page's monotonic clock.
// A late acknowledgement from a previous stream cannot release a new frame.
export function connectStream(
  host: StreamBridge,
  sourceRate = 60,
  render?: (fps: number, transparent: boolean) => void,
) {
  let due = frameGate(30);
  let id = 0,
    rate = 0,
    keyAt = -Infinity,
    skipped = 0,
    resets = 0;
  let encoder: VideoEncoder | undefined;
  let primed = false;
  const pending = new Set<number>();
  function close() {
    const old = encoder;
    encoder = undefined;
    primed = false;
    if (old && old.state !== "closed") old.close();
    pending.clear();
    keyAt = -Infinity;
    due = frameGate(30);
  }
  function fail() {
    if (id) host.postMessage("video " + id + " error 0 0 -");
    id = 0;
    close();
  }
  host.addEventListener?.("message", ({ data }) => {
    if (typeof data !== "string") return;
    const [op, gen, arg, key] = data.split(" ");
    // Spout's output controls can change while VRCDN stays on air. Keep the
    // encoder and its timestamps alive while the renderer changes cadence.
    if (op === "render") {
      if ((gen !== "30" && gen !== "60") || (arg !== "0" && arg !== "1"))
        return;
      if (sourceRate !== Number(gen)) due = frameGate(30);
      sourceRate = Number(gen);
      render?.(sourceRate, arg === "1");
      return;
    }
    if (op === "ack" && Number(gen) === id && pending.delete(Number(arg))) {
      if (key === "1") keyAt = -Infinity;
      resets = 0;
    }
    if (op !== "cast") return;
    close();
    rate = Number(arg);
    id = videoRates.includes(rate) ? Number(gen) : 0;
    skipped = resets = 0;
  });
  function send(kind: string, timestamp: number, bytes: Uint8Array) {
    host.postMessage(
      ["video", id, kind, timestamp, skipped, base64(bytes)].join(" "),
    );
    skipped = 0;
  }
  function open() {
    const current = new VideoEncoder({
      output(chunk, metadata) {
        if (encoder !== current || !pending.has(chunk.timestamp)) return;
        primed = true;
        const description = metadata?.decoderConfig?.description;
        if (description) {
          const bytes = ArrayBuffer.isView(description)
            ? new Uint8Array(
                description.buffer,
                description.byteOffset,
                description.byteLength,
              )
            : new Uint8Array(description);
          send("config", 0, bytes);
        }
        const bytes = new Uint8Array(chunk.byteLength);
        chunk.copyTo(bytes);
        send(chunk.type, chunk.timestamp, bytes);
      },
      error() {
        if (encoder === current) fail();
      },
    });
    encoder = current;
    current.configure(config(rate));
    return current;
  }
  return (canvas: HTMLCanvasElement, t: number) => {
    if (!id || (sourceRate > 30 && !due(t))) return;
    const timestamp = Math.round(t * 1000);
    const oldest = pending.values().next().value;
    // On a cold Windows driver the first hardware callback can take several
    // seconds. Once frames flow, recover a stall much sooner.
    if (
      oldest !== undefined &&
      timestamp - oldest > (primed ? 1500000 : 12000000)
    ) {
      if (++resets > 1) return fail();
      close();
    }
    // Bound the encoder and the WebView message queue together. Drop before
    // encoding so the next frame never refers to a discarded picture.
    if (pending.size >= 3) {
      if (primed) skipped++;
      return;
    }
    try {
      const out = encoder ?? open();
      const frame = new VideoFrame(canvas, { timestamp });
      try {
        const keyFrame = t - keyAt >= 930;
        if (keyFrame) keyAt = t;
        pending.add(timestamp);
        out.encode(frame, { keyFrame });
      } finally {
        frame.close();
      }
    } catch {
      fail();
    }
  };
}
