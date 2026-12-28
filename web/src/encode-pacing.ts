import { frameGate } from "../../src/stage-delivery.ts";

// One outstanding capture request, a short codec queue and an absolute
// target deadline. An overloaded encoder skips only unencoded pictures.
export class Cadence {
  private top: number;
  private adaptive: boolean;
  private due: (now: number) => boolean;
  private healthy = 0;
  private misses = 0;
  private warming = true;
  private start: number;
  fps: number;
  dropped = 0;
  waiting = false;
  constructor(fps: number, adaptive: boolean, now: number) {
    this.top = this.fps = fps;
    this.adaptive = adaptive;
    this.due = frameGate(fps);
    this.start = now;
  }

  request(now: number, congested: boolean) {
    if (this.adaptive && now - this.start >= 1000) this.adjust(now);
    if (!this.due(now)) return false;
    if (this.waiting || congested) {
      this.skip();
      return false;
    }
    this.waiting = true;
    return true;
  }

  skip(n = 1) {
    this.dropped += n;
    this.misses += n;
  }

  private adjust(now: number) {
    let target = this.fps;
    // A hardware encoder can spend several frames initializing. Keep
    // counting those skips, but adapt only to sustained pressure.
    // Use whole divisors of 30/60 fps so the Program renderer and encoder
    // can shed the same work and retain evenly spaced pictures.
    if (!this.warming && this.misses >= Math.max(2, this.fps / 10))
      target = Math.max(15, Math.floor(this.fps / 2));
    this.warming = false;
    if (this.misses || target === this.top) this.healthy = 0;
    else if (++this.healthy >= 3) target = Math.min(this.top, this.fps * 2);
    this.misses = 0;
    this.start = now;
    if (target === this.fps) return;
    this.healthy = 0;
    this.fps = target;
    this.due = frameGate(target);
  }
}

export function keyDue(at: number, last: number, seconds: number, fps: number) {
  return at - last >= 1_000_000 * seconds - 500_000 / fps;
}

// AudioContext.currentTime may jump forward in 10 ms steps. At 60 fps that
// can map two consecutive pictures to the same slot. Retain the expected
// cadence within one frame, then skip straight to the audio clock.
export function pictureTime(seconds: number, fps: number, previous: number) {
  const exact = seconds * fps;
  const next = Math.round((previous * fps) / 1_000_000) + 1;
  const slot = Math.abs(exact - next) < 0.95 ? next : Math.round(exact);
  return Math.round((slot * 1_000_000) / fps);
}
