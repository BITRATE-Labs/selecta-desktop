// Plays a cut piece of a recorded take (Scripts/shader-slices.mjs) into the
// signal layer exactly as the live page would hear it. For tests and the lab.
import { analyse, music } from "../stage-music.ts";
import type { DeckView } from "../stage-draw";
import { listener, type Sound } from "./signals.ts";

export type Slice = {
  seconds: number;
  packets: {
    t: number;
    sound: Sound;
    spectrum: number[];
    master: number;
    cross: number;
    decks: (Omit<DeckView, "bins"> & { id: string })[];
  }[];
  bins: Record<string, string>;
  truth: { kick: number[]; snare: number[]; covered: number };
};

export function replay(slice: Slice) {
  const ears = listener();
  const waves = new Map(
    Object.entries(slice.bins).map(([id, text]) => [
      id,
      Uint8Array.from(atob(text), (c) => c.charCodeAt(0)),
    ]),
  );
  let next = 0;
  const levels: number[] = [];
  function picture(t: number) {
    while (next < slice.packets.length && slice.packets[next].t <= t)
      ears.hear(slice.packets[next++].sound, t);
    const p = slice.packets[Math.max(0, next - 1)];
    analyse(music, {
      t,
      count: p.decks.length,
      view: (i) => {
        const d = p.decks[i];
        // stage.ts smooths levels the same way before ranking the decks.
        const v = levels[i] ?? 0;
        levels[i] = v + (d.level - v) * (d.level > v ? 0.24 : 0.046);
        return {
          ...d,
          index: i,
          level: levels[i],
          raw: d.level,
          pos: d.playing ? d.pos + (t - p.t) * 48 : d.pos,
          bins: waves.get(d.id),
        } as DeckView;
      },
      spectrum: p.spectrum,
      master: p.master,
      cross: p.cross,
    });
    return ears.frame(t, music);
  }
  // The run-up before the clip settles the levels.
  let clock = Math.ceil((slice.packets[0].t * 60) / 1000);
  return {
    /** Signals for the picture at `t` ms. Ask in order, 60 a second. */
    at(t: number) {
      while (clock < Math.round((t * 60) / 1000))
        picture((clock++ * 1000) / 60);
      clock++;
      return picture(t);
    },
  };
}
