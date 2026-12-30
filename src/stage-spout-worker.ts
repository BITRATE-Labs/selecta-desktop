// Read the shared alpha stream off the Stage animation thread. Only decode
// the newest complete frame once the previous one has reached the canvas.
import { FrameReader, Newest } from "./stage-camera-reader";

type Packet = Uint8Array<ArrayBuffer> | null;
const frames = new Newest<Packet>((packet) => void show(packet));
async function show(packet: Packet) {
  if (packet && packet.length >= 8) {
    const dims = new DataView(packet.buffer);
    const w = dims.getUint16(0),
      h = dims.getUint16(2);
    if (w && h && w <= 1920 && h <= 1080 && packet.length === 4 + w * h * 4) {
      try {
        const rgba = new ImageData(
          new Uint8ClampedArray(packet.buffer, 4),
          w,
          h,
        );
        const frame = await createImageBitmap(rgba);
        self.postMessage(frame, { transfer: [frame] });
        return;
      } catch {
        /* Graphics device reset. Clear until a new picture arrives. */
      }
    }
  }
  self.postMessage(null);
}

type Start = { url: string; preview?: string };
onmessage = ({ data }: MessageEvent<Start | "next">) => {
  if (data === "next") frames.taken();
  else void receive(data);
};

async function receive({ url, preview }: Start) {
  for (;;) {
    let stream: ReadableStreamDefaultReader<Uint8Array> | undefined;
    try {
      const response = await fetch(url, {
        cache: "no-store",
        headers: preview ? { "X-Selecta-Preview": preview } : undefined,
      });
      if (!response.ok || !response.body) throw Error("No Spout input");
      stream = response.body.getReader();
      // A one-byte heartbeat retains a still picture without resending it.
      const reader = new FrameReader(4 + 1920 * 1080 * 4, 1);
      for (;;) {
        const { done, value } = await stream.read();
        if (done) break;
        const frame = reader.push(value);
        if (frame !== undefined) frames.offer(frame);
      }
    } catch {
      /* The input or stage is off. */
    } finally {
      await stream?.cancel().catch(() => {});
    }
    frames.offer(null);
    await new Promise((r) => setTimeout(r, 750));
  }
}
