// Reads the picture stream beside the page. A page busy with its visuals
// would drain it late, and every picture after that would be old.
import { FrameReader, Newest } from "./stage-camera-reader";

const out = new Newest<Blob | null>((jpeg) => postMessage(jpeg));
onmessage = ({ data }: MessageEvent<string>) => {
  if (data === "next") out.taken();
  else void follow(data);
};

async function follow(url: string) {
  for (;;) {
    try {
      const { ok, body } = await fetch(url);
      if (!ok || !body) throw Error("No camera");
      const stream = body.getReader(),
        reader = new FrameReader();
      for (;;) {
        const { done, value } = await stream.read();
        if (done) break;
        const jpeg = reader.push(value);
        if (jpeg !== undefined) out.offer(jpeg && new Blob([jpeg]));
      }
    } catch {
      /* Selecta is closed, or Program has no webcam yet. */
    }
    out.offer(null);
    await new Promise((r) => setTimeout(r, 1000));
  }
}
