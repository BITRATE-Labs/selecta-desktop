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
      this.next = time + 125;
      void this.capture().then(
        (image) => {
          if (this.pending !== request) return image.close();
          this.pending = undefined;
          this.current?.close();
          this.current = image;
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
