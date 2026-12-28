import workerUrl from "./encode-worker.ts?worker&url";
import tapUrl from "./encode-worklet.ts?worker&url";
import {
  selectCodecs,
  type CaptureSettings,
  type Codecs,
  type EncodedStats,
} from "./encode-config";
import type { FromWorker } from "./encode-worker";
import { pictureTime } from "./encode-pacing";

export { encoderSupport, type EncodedStats } from "./encode-config";
export type ProgramOptions = Omit<CaptureSettings, "width" | "height"> & {
  canvas: HTMLCanvasElement;
  master: AudioNode;
  write: (bytes: Uint8Array) => void;
  error: (message: string) => void;
  stats?: (value: EncodedStats) => void;
  signal?: AbortSignal;
};

const installed = new WeakMap<BaseAudioContext, Promise<void>>();
function install(ctx: BaseAudioContext) {
  let module = installed.get(ctx);
  if (!module) {
    module = ctx.audioWorklet.addModule(tapUrl).catch(() => {
      installed.delete(ctx);
      throw Error(
        "Could not load the master audio tap. Refresh and try again.",
      );
    });
    installed.set(ctx, module);
  }
  return module;
}

type Session = { stop(): Promise<void> };

function sendBytes(write: ProgramOptions["write"], bytes: Uint8Array) {
  const limit = 1024 * 1024;
  if (bytes.length <= limit) return write(bytes);
  // Each callback may pass the underlying buffer to a different worker.
  for (let i = 0; i < bytes.length; i += limit)
    write(bytes.slice(i, i + limit));
}

// The caller owns the canvas, the master bus and the output connection.
// Only the clean capture tap is connected and disconnected here.
export async function encodeProgram(o: ProgramOptions): Promise<Session> {
  o.signal?.throwIfAborted();
  const ctx = o.master.context;
  if (ctx.sampleRate !== 48000 || ctx.state !== "running" || !ctx.audioWorklet)
    throw Error("Start the 48 kHz audio engine before going live.");
  const { width, height } = o.canvas;
  const [codecs] = await Promise.all([
    selectCodecs({ ...o, width, height }),
    install(ctx),
  ]);
  o.signal?.throwIfAborted();
  try {
    return start(o, codecs);
  } catch {
    throw Error(
      "Could not open the live encoding worker. Refresh and try again.",
    );
  }
}

function start(o: ProgramOptions, codecs: Codecs) {
  const ctx = o.master.context;
  const worker = new Worker(workerUrl, { type: "module" });
  let tap: AudioWorkletNode | undefined;
  let connected = false;
  const { port1, port2 } = new MessageChannel();
  let active = false,
    closed = false;
  let stopping: Promise<void> | undefined;
  let stopped: (() => void) | undefined;
  let lastData = performance.now(),
    lastFrame = -1,
    epoch = 0;

  return new Promise<Session>((resolve, reject) => {
    const watchdog = window.setInterval(() => {
      if (performance.now() - lastData > (active ? 3000 : 8000))
        fail(
          "Live encoding stalled. Check audio and lower the video settings.",
        );
    }, 1000);
    let deadline = 0;

    function close() {
      closed = true;
      window.clearInterval(watchdog);
      window.clearTimeout(deadline);
      o.signal?.removeEventListener("abort", cancel);
      if (tap) {
        tap.port.postMessage("stop");
        tap.port.close();
        if (connected) {
          try {
            o.master.disconnect(tap);
          } catch {
            // The caller may already have torn down the master bus.
          }
        }
      }
      port1.close();
      port2.close();
      worker.terminate();
      stopped?.();
    }

    function fail(message: string) {
      if (closed) return;
      close();
      if (active) o.error(message);
      else reject(Error(message));
    }
    function cancel() {
      if (closed) return;
      close();
      if (!active) reject(new DOMException("Stream cancelled", "AbortError"));
    }
    function stop() {
      if (closed) return Promise.resolve();
      if (!stopping) {
        stopping = new Promise<void>((done) => {
          stopped = done;
        });
        // Stop through the worklet's ordered PCM port, then flush both codecs.
        tap?.port.postMessage("stop");
        deadline = window.setTimeout(
          () => fail("Live output could not finish in time."),
          3000,
        );
      }
      return stopping;
    }

    function capture() {
      if (stopping) return;
      const at =
        lastFrame === -1
          ? 0
          : pictureTime(ctx.currentTime - epoch / 48000, o.fps, lastFrame);
      if (at <= lastFrame) return worker.postMessage({ type: "skip" });
      if (
        o.canvas.width !== codecs.video.width ||
        o.canvas.height !== codecs.video.height
      )
        return fail("The live picture changed size. Start the stream again.");
      const frame = new VideoFrame(o.canvas, {
        timestamp: at,
        alpha: "discard",
      });
      try {
        worker.postMessage({ type: "frame", frame }, [frame]);
        lastFrame = at;
      } finally {
        frame.close();
      }
    }

    function consume(data: FromWorker) {
      if (data.type === "error") return fail(data.message);
      if (data.type === "done") return close();
      if (data.type === "stats") return o.stats?.(data.value);
      if (data.type === "capture") return capture();
      if (data.type === "ready") {
        // Both clocks count frames on the same AudioContext. Main-thread
        // or hardware encoder delays never advance one track independently.
        epoch = Math.round(ctx.currentTime * 48000);
        tap!.port.postMessage({ epoch, port: port1 }, [port1]);
        o.master.connect(tap!);
        connected = true;
        return capture();
      }
      if (data.type === "data") {
        const bytes = data.bytes;
        const size = bytes.byteLength;
        sendBytes(o.write, bytes);
        if (closed) return;
        lastData = performance.now();
        worker.postMessage({ type: "received", size });
        if (!active) {
          active = true;
          resolve({ stop });
        }
      }
    }

    try {
      tap = new AudioWorkletNode(ctx, "selecta-program-master", {
        numberOfOutputs: 0,
        channelCount: 2,
        channelCountMode: "explicit",
        channelInterpretation: "discrete",
      });
      tap.onprocessorerror = () =>
        fail("The stream lost the master audio tap.");
      o.signal?.addEventListener("abort", cancel, { once: true });
      worker.onerror = () =>
        fail("Live encoding failed. Check H.264 and AAC support.");
      worker.onmessageerror = () =>
        fail("The live encoder could not deliver a frame.");
      worker.onmessage = ({ data }: MessageEvent<FromWorker>) => {
        if (closed) return;
        try {
          consume(data);
        } catch {
          fail(
            data.type === "data"
              ? "Could not send live output. Check the stream helper."
              : "Could not capture live output. Check the picture and audio.",
          );
        }
      };
      worker.postMessage({ type: "start", codecs, port: port2 }, [port2]);
    } catch {
      fail("Could not start live audio and video encoding.");
    }
  });
}
