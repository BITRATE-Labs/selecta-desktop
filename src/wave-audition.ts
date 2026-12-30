import { issue, type Deck, type Side } from "./api";
import { wakeMotion } from "./motion";
import { pausedScrub } from "./paused-scrub";
import type { followPointer } from "./wave-follow";

export function waveAudition(
  i: Side,
  d: Deck,
  follow: ReturnType<typeof followPointer>,
  from: number,
  overview: boolean,
  fine: boolean,
  level: number,
  signal: AbortSignal,
) {
  const platter = !overview && !d.playing ? pausedScrub(from, fine) : undefined;
  const identity = { side: i, id: d.id, rev: d.rev };
  const slider = [i, d.id, d.rev, "scrub_to"].join(".");
  let prior = -1,
    sent = -Infinity,
    interval = 16;
  let landed: number | undefined;
  const land = (at: number) => {
    if (landed === at) return;
    landed = at;
    void issue("control", {
      change: { op: "end_scrub", ...identity, scrub_end: at, value: 0 },
    }).then(wakeMotion);
  };
  const sendStep = (at: number, t: number, elapsed: number) => {
    // Renew a stationary hand only while it owns the 90 ms lease.
    if (at === prior && elapsed < 40) return true;
    if (prior !== -1 && at !== prior)
      interval = Math.min(48, Math.max(elapsed, interval * 0.85));
    prior = at;
    sent = t;
    landed = undefined;
    const pointer_move = {
      frames: Math.round(60 * interval),
      level,
      overview,
    };
    const done = issue(
      "control",
      { change: { op: "scrub_to", ...identity, value: at, pointer_move } },
      slider,
      signal,
    );
    if (platter) void done.then(wakeMotion);
    return true;
  };
  return {
    paused: !!platter,
    land,
    play(target: number) {
      if (!platter) follow.move(target);
      else if (prior === -1) follow.resume(true);
      const t = performance.now();
      platter?.aim(target, t);
      const elapsed = t - sent;
      if (elapsed < 15) return true;
      const step = platter?.tick(t);
      if (step?.land) {
        land(step.at);
        prior = -1;
        sent = -Infinity;
        interval = 16;
        return false;
      }
      if (platter && !step) return false;
      const at = step?.at ?? target;
      return sendStep(at, t, elapsed);
    },
  };
}
