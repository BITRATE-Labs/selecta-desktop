export type WatchTick = { type: "watch-tick"; frame: number; elapsed: number };

/** Only the public listener can join before Web Audio starts. While its
 * device frame is parked, add the page's monotonic elapsed time to the room
 * clock. On resume keep that offset, then count only real audio frames. */
export class WatchClock {
  private rendered = -1;
  private paused = -1;
  private baseline = 0;
  private offset = 0;

  now(audioSeconds: number) {
    return audioSeconds * 1000 + this.offset;
  }

  render(frame: number, audioSeconds: number) {
    this.rendered = frame;
    return this.now(audioSeconds);
  }

  tick(message: WatchTick, frame: number, audioSeconds: number) {
    // A statechange can reach the page after the first output callback.
    // Reject that last in-flight message even if the frame is still zero.
    if (message.frame !== frame || frame <= this.rendered) return;
    if (frame !== this.paused) {
      this.paused = frame;
      this.baseline = this.offset;
    }
    const next = this.baseline + message.elapsed;
    if (!Number.isFinite(next) || next <= this.offset) return;
    this.offset = next;
    return this.now(audioSeconds);
  }
}
