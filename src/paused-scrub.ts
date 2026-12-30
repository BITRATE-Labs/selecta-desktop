// A paused platter accelerates toward the pointer. The clock renders each
// short leg and the waveform follows that clock, never the unmet destination.
const framesPerMs = 48;
const rampMs = 150;
const holdMs = 500;

export function pausedScrub(from: number, fine: boolean) {
  const top = (fine ? 0.6 : 2.5) * framesPerMs;
  let pos = from,
    goal = from,
    speed = 0,
    changed = 0,
    previous: number | undefined;
  let parked = false;
  return {
    aim(at: number, now: number) {
      if (at === goal) return;
      changed = now;
      goal = at;
      parked = false;
    },
    tick(now: number) {
      if (parked) return;
      const distance = goal - pos;
      // One silent landing for a long, deliberate jump. A new movement
      // resumes the same grab without auditioning the gap.
      if (now - changed >= holdMs && Math.abs(distance) > top * 1000) {
        parked = true;
        previous = undefined;
        speed = 0;
        pos = goal;
        return { at: goal, land: true };
      }
      // Never pay for a late paint with a burst of backlog.
      const dt =
        previous === undefined ? 16 : Math.max(0, Math.min(48, now - previous));
      previous = now;
      if (speed * distance < 0) speed = 0;
      const next =
        Math.sign(distance) *
        Math.min(top, Math.abs(speed) + (top * dt) / rampMs);
      const step = (speed + next) * 0.5 * dt;
      if (Math.abs(step) >= Math.abs(distance)) {
        speed = 0;
        pos = goal;
      } else {
        speed = next;
        pos += step;
      }
      return { at: Math.round(pos), land: false };
    },
  };
}
