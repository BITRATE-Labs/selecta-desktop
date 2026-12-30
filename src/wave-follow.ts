import type { Deck, Side } from "./api";
import { current, listen, wakeMotion } from "./motion";
import type { Anchor } from "./transport-view";

// Only the waveform layers follow a mouse gesture. Audio meters, sync,
// recordings and other DJs continue to read the real transport clock.
type Listener = (frame: Anchor | undefined) => void;
type Target = {
  id: string;
  rev: number;
  pos: number;
  released: boolean;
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
      if (
        frame.review !== undefined ||
        !h ||
        h.id !== t.id ||
        h.rev !== t.rev ||
        (t.released &&
          !h.remaining &&
          Math.abs(h.pos - t.pos) <= (h.speed ? 2880 : 1))
      ) {
        window.clearTimeout(t.timeout);
        targets.delete(i);
        continue;
      }
      if (!projected || projected === frame)
        projected = { ...frame, decks: frame.decks.slice() };
      projected.decks[i] = { ...h, pos: t.pos, speed: 0, remaining: 0 };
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
    move(at: number) {
      const prior = targets.get(i);
      if (prior === t && t.pos === at) return;
      window.clearTimeout(prior?.timeout);
      t.pos = at;
      targets.set(i, t);
      update();
    },
    release(at: number, command: Promise<true | void>) {
      this.move(at);
      t.released = true;
      // A refused action, lost clock or a sync snap can land elsewhere.
      t.timeout = window.setTimeout(clear, 600);
      void command.then((ok) => {
        if (!ok) clear();
        else wakeMotion();
      });
    },
    clear,
  };
}
