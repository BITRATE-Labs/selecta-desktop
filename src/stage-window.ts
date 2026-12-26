export async function captureWindow() {
  const response = await fetch("window.jpg", {
    cache: "no-store",
    signal: AbortSignal.timeout(2000),
  });
  if (!response.ok) throw Error("Window unavailable");
  return createImageBitmap(await response.blob());
}

// A slow capture must never queue work behind the audio or animation clock.
export class WindowFrames {
  private current?: ImageBitmap;
  private pending?: object;
  private next = 0;
  private capture: typeof captureWindow;

  constructor(capture = captureWindow) {
    this.capture = capture;
  }

  read(enabled: boolean, time: number) {
    if (!enabled) {
      this.current?.close();
      this.current = this.pending = undefined;
      this.next = 0;
      return;
    }
    if (!this.pending && time >= this.next) {
      const request = (this.pending = {});
      const started = performance.now();
      this.next = time + 62.5;
      void this.capture().then(
        (image) => {
          if (this.pending !== request) return image.close();
          this.pending = undefined;
          this.current?.close();
          this.current = image;
          // Leave room for mixing and input when WebView capture is slow.
          const cost = performance.now() - started;
          this.next = time + Math.min(250, Math.max(62.5, cost * 2));
        },
        () => {
          if (this.pending !== request) return;
          this.pending = undefined;
          this.current?.close();
          this.current = undefined;
          this.next = time + 750;
        },
      );
    }
    return this.current;
  }
}
