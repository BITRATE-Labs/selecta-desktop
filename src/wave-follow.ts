import type { Deck, Side } from "./api";
import { current, listen, wakeMotion } from "./motion";
import type { Anchor } from "./transport-view";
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

function update(frame = current()) {
  projected = frame;
  if (frame && targets.size) {
    for (const [i, t] of targets) {
      const h = frame.decks[i];
      const snap = t.motion && snapHead(t.motion, frame);
      if (
        frame.review !== undefined ||
        !h ||
        h.id !== t.id ||
        h.rev !== t.rev ||
        (t.motion && !snap) ||
        (t.released &&
          !h.remaining &&
          (snap
            ? t.accepted && h.speed > 0 && Math.abs(h.pos - snap.pos) <= 1
            : Math.abs(h.pos - t.pos) <= (h.speed ? 2880 : 1)))
      ) {
        window.clearTimeout(t.timeout);
        targets.delete(i);
        continue;
      }
      if (!projected || projected === frame)
        projected = { ...frame, decks: frame.decks.slice() };
      projected.decks[i] = {
        ...h,
        pos: snap?.pos ?? t.pos,
        speed: snap?.speed ?? 0,
        remaining: 0,
      };
      if (snap) {
        if (projected.history === frame.history)
          projected.history = frame.history?.slice() ?? [];
        projected.history![i] = snap.history;
      }
    }
  }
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
    resume() {
      // A new rim turn takes over from a previous seek or scratch.
      // A pending Smart Sync landing already advances with its reference.
      const prior = targets.get(i);
      if (!prior?.released || prior.motion) return;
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
