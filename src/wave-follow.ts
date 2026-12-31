import type { Deck, Side } from "./api";
import { current, listen, wakeMotion } from "./motion";
import { framesPerMs, now, position } from "./transport-view";
import type { Anchor, Head } from "./transport-view";
import { snapHead, type SnapMotion } from "./snap-motion";

// Only the waveform layers follow a mouse gesture. Audio meters, sync,
// recordings and other DJs continue to read the real transport clock.
type Listener = (frame: Anchor | undefined) => void;
type Target = {
  id: string;
  rev: number;
  pos: number;
  released: boolean;
  motion?: SnapMotion;
  accepted?: boolean;
  timeout?: number;
};
const targets = new Map<Side, Target>();
const listeners = new Set<Listener>();
// A deck that was just told to stop. The sound goes on for a few milliseconds,
// and the desk says where it ended a moment after that. The picture may go a
// little past the press meanwhile, then on to that place at its own speed.
type Rest = Pick<Head, "id" | "rev" | "starts" | "pos" | "speed"> & {
  since: number;
  limit: number;
  stopped?: { at: number; when: number; from: number };
};
const rests = new Map<Side, Rest>();
const allowance = 5 * framesPerMs;
const block = 20 * framesPerMs;
const answer = 400;
let stop: (() => void) | undefined;
let projected: Anchor | undefined;

function reached(h: Head, t: Target, snap: ReturnType<typeof snapHead>) {
  if (!t.released || h.remaining) return false;
  if (snap) return t.accepted && h.speed > 0 && Math.abs(h.pos - snap.pos) <= 1;
  return Math.abs(h.pos - t.pos) <= (h.speed ? 2880 : 1);
}
function detached(h: Head | undefined, t: Target) {
  return !h || h.id !== t.id || h.rev !== t.rev;
}

function discard(i: Side, t: Target) {
  window.clearTimeout(t.timeout);
  targets.delete(i);
}

function copyHistory(next: Anchor, frame: Anchor, i: Side, history: number) {
  if (!next.history || next.history === frame.history)
    next.history = frame.history?.slice() ?? [];
  next.history[i] = history;
}

/** How a stopping deck is drawn, or nothing once the desk's own place will do. */
function restingHead(h: Head | undefined, r: Rest, when: number) {
  if (!h || h.id !== r.id || h.rev !== r.rev || h.starts !== r.starts) return;
  const t = now();
  if (h.speed) {
    if (r.stopped || t - r.since > answer) return;
    const stops = Math.max(0, (r.limit - h.pos) / h.speed);
    return { ...h, pos: Math.min(h.pos, r.limit), stops };
  }
  const passed = (since: number) => (t - since) * framesPerMs * r.speed;
  r.stopped ??= {
    at: h.pos,
    when: t,
    from: Math.min(r.limit, r.pos + passed(r.since)),
  };
  const { at, from } = r.stopped;
  if (h.pos !== at || from - at > block) return;
  // Less than a block too far. A step back would be seen, this is not.
  if (from >= at) return { ...h, pos: from };
  if (from + passed(r.stopped.when) >= at) return;
  const pos = from + (when - r.stopped.when) * framesPerMs * r.speed;
  return { ...h, pos, speed: r.speed, stops: (at - pos) / r.speed };
}

/** Lets the picture of a playing deck come to rest from the press on. */
export function restWave(i: Side) {
  const frame = current();
  const h = frame?.decks[i];
  if (!frame || !h || h.speed <= 0 || frame.review !== undefined) return;
  const { id, rev, starts, speed } = h;
  const since = now();
  const pos = position(
    h,
    since - frame.when,
    Infinity,
    frame.history?.[i],
    frame.reach,
  );
  const limit = pos + allowance * speed;
  rests.set(i, { id, rev, starts, speed, pos, since, limit });
  update();
}

function projectFrame(frame: Anchor) {
  let next = frame;
  for (const [i, r] of rests) {
    const h = restingHead(frame.decks[i], r, frame.when);
    if (!h) {
      rests.delete(i);
      continue;
    }
    if (next === frame) next = { ...frame, decks: frame.decks.slice() };
    next.decks[i] = h;
  }
  for (const [i, t] of targets) {
    const h = frame.decks[i];
    if (frame.review !== undefined || detached(h, t)) {
      discard(i, t);
      continue;
    }
    const snap = t.motion && snapHead(t.motion, frame);
    if ((t.motion && !snap) || reached(h, t, snap)) {
      discard(i, t);
      continue;
    }
    if (next === frame) next = { ...frame, decks: frame.decks.slice() };
    next.decks[i] = {
      ...h,
      pos: snap?.pos ?? t.pos,
      speed: snap?.speed ?? 0,
      remaining: 0,
    };
    if (snap) copyHistory(next, frame, i, snap.history);
  }
  return next;
}

function update(frame = current()) {
  projected = frame && targets.size + rests.size ? projectFrame(frame) : frame;
  for (const fn of listeners) fn(projected);
}

export function listenWaves(fn: Listener) {
  listeners.add(fn);
  if (!stop) stop = listen(update);
  else fn(projected);
  return () => {
    listeners.delete(fn);
    if (!listeners.size) {
      stop?.();
      stop = undefined;
      projected = undefined;
    }
  };
}
export const waveFrame = () => projected ?? current();

export function followPointer(i: Side, d: Deck) {
  const t: Target = { id: d.id, rev: d.rev, pos: d.pos, released: false };
  const clear = () => {
    window.clearTimeout(t.timeout);
    if (targets.get(i) !== t) return;
    targets.delete(i);
    update();
  };
  return {
    resume(takeOver = false) {
      // A rim turn preserves a moving Sync guide. A new paused scratch
      // follows the real head, even after a previous projected landing.
      const prior = targets.get(i);
      if (!prior?.released || (prior.motion && !takeOver)) return;
      window.clearTimeout(prior.timeout);
      targets.delete(i);
      update();
    },
    move(at: number) {
      const prior = targets.get(i);
      if (prior === t && t.pos === at) return;
      window.clearTimeout(prior?.timeout);
      t.pos = at;
      targets.set(i, t);
      update(current() ?? t.motion?.fallback);
    },
    release(at: number, command: Promise<true | void>, motion?: SnapMotion) {
      t.motion = motion;
      this.move(at);
      t.released = true;
      if (!motion) t.timeout = window.setTimeout(clear, 600);
      void command.then((ok) => {
        if (targets.get(i) !== t) return;
        if (!ok) clear();
        else {
          // A live snap may be queued behind another control. Only start
          // the clock-loss timeout once the desk has accepted this command.
          if (motion) {
            t.accepted = true;
            t.timeout = window.setTimeout(clear, 600);
          }
          wakeMotion();
        }
      });
    },
    clear,
  };
}
