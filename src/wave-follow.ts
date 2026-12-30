import type { Deck, Side } from "./api";
import { current, listen, wakeMotion } from "./motion";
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

function projectFrame(frame: Anchor) {
  let next = frame;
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
  projected = frame && targets.size ? projectFrame(frame) : frame;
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
