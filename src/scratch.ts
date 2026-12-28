// The detail waveform drag is a position target. Each dragged pixel owes the
// transport framesPerPixel × SCRUB_MULTIPLIER frames; each tick pays what it
// can at up to SCRUB_MAX × normal speed. A still pointer owes nothing, so the
// music stops under it, wherever it is.

// 1 keeps the grabbed spot under the pointer. Raise it if 1:1 feels slow.
export const SCRUB_MULTIPLIER = 1;
// Fastest catch-up, × normal speed. engine/src/mix/transport.rs rejects more.
export const SCRUB_MAX = 7;
export const scrubLeaseMs = 90;

// Positions are mixer frames, `hz` frames per second.
export function chase(
  from: number,
  length: number,
  framesPerPixel: number,
  hz: number,
) {
  let target = from,
    at = from,
    speed = 0,
    first = true,
    awaitingHead = false;
  return {
    // Pixels moved against the music: dragging left plays forward.
    drag(pixels: number) {
      target += pixels * framesPerPixel * SCRUB_MULTIPLIER;
      // The deck stops at the ends; owing past them would only add a dead zone.
      target = Math.max(0, Math.min(length - 1, target));
    },
    // Preview speed is bounded. The final position follows the full drag,
    // including any pointer movement since the last paint.
    finish(pixels: number) {
      return Math.max(
        0,
        Math.min(
          length - 1,
          Math.round(target + pixels * framesPerPixel * SCRUB_MULTIPLIER),
        ),
      );
    },
    // The last speed ran for `ran` ms. Aim to pay the rest over `next` ms.
    tick(
      ran: number,
      next: number,
      head?: { pos: number; speed: number; remaining: number },
    ) {
      // After the lease expires, the mixer can already be playing normally
      // or snapped back into sync. Never integrate a stale scratch speed.
      if (ran >= scrubLeaseMs) awaitingHead = true;
      if (awaitingHead && !head) {
        speed = 0;
        return speed;
      }
      // Playback continues until the drag threshold. After that, only trust
      // reports that reflect the last command, never an older velocity still
      // in flight. Integrate between reports when the mixer is busy.
      if (
        head &&
        (awaitingHead || first || (head.remaining > 0 && head.speed === speed))
      )
        at = head.pos;
      else at += (speed * hz * ran) / 1000;
      awaitingHead = false;
      first = false;
      const want = ((target - at) * 1000) / (hz * next);
      speed =
        Math.abs(want) < 1e-4
          ? 0
          : Math.max(-SCRUB_MAX, Math.min(SCRUB_MAX, want));
      return speed;
    },
    get owed() {
      return target - at;
    },
  };
}
