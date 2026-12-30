// One stream per page, shared by all of its Spout layers. Transfer decoded
// pictures from the worker, and request the next one only after a draw.
export class SpoutFrames {
  private reader?: Worker;
  private current?: ImageBitmap;
  private waiting = false;
  private preview?: string;

  stop() {
    this.reader?.terminate();
    this.reader = undefined;
    this.current?.close();
    this.current = undefined;
    this.waiting = false;
  }

  read(enabled: boolean, preview?: string) {
    if (!enabled || preview !== this.preview) this.stop();
    if (!enabled) return;
    if (!this.reader) {
      this.preview = preview;
      const from = (this.reader = new Worker(
        new URL("./stage-spout-worker.ts", import.meta.url),
        { type: "module" },
      ));
      from.onmessage = ({ data }: MessageEvent<ImageBitmap | null>) => {
        if (from !== this.reader) return data?.close();
        this.current?.close();
        this.current = data ?? undefined;
        this.waiting = true;
      };
      from.postMessage({ url: new URL("spout", location.href).href, preview });
    }
    if (this.waiting) {
      this.waiting = false;
      this.reader.postMessage("next");
    }
    return this.current;
  }
}
