// The tracks that are heard together have a cell of the picture each, two to
// four of them round one point. A cell is as large as its track is loud. A new
// one cracks open between the others, and one that leaves is squeezed out.
// No browser APIs: Tests/shader-mix.mjs runs it. glsl.ts finds the cell of a
// pixel, and show.ts draws them.
import { apart } from "./tint.ts";

export type DeckSplit = {
  mode: "fixed" | "rotate" | "drift" | "off";
  /** One full turn or round trip, in bars. */
  bars: number;
  /** Intensity in percent. */
  tint: number;
  edge: number;
};
export const defaultSplit: DeckSplit = {
  mode: "fixed",
  bars: 16,
  tint: 100,
  edge: 100,
};

/** What a deck has to say for itself. */
export type Voice = {
  id: string;
  /** How much of it the room hears, in any unit. */
  loud: number;
  /** Heard well enough to be given a cell, and still enough to keep it. */
  joins: boolean;
  stays: boolean;
  tints?: number[];
  key?: string;
};
type Cell = {
  deck: number;
  id: string;
  size: number;
  /** The size it is on its way to, or -1 for a new one. */
  aim: number;
  /** What the size follows, so that it neither starts nor stops with a jerk. */
  pull: number;
  /** Two linear colours, and what they were made of. */
  ink: number[];
  of: string;
  gone: boolean;
};

const clamp = (x: number, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, x));
/** The lean of everything, on a picture that is squeezed into a square. */
const LEAN = 0.286745 / (16 / 9),
  /** Where they meet: under the logo, which reaches down to -0.46. */
  LOW = -0.62,
  /** The first border runs down from there. */
  DOWN = Math.atan2(-LEAN, -1) / (2 * Math.PI),
  STEPS = 240;

/** Where each cell begins, in turns clockwise from the first border, so that
 * it has its `sizes` part of the picture as seen from the point x, y. */
export function borders(sizes: number[], x: number, y: number, start = DOWN) {
  const starts = [0];
  const slices = Array.from({ length: STEPS }, (_, i) => {
    const a = 2 * Math.PI * (start + (i + 0.5) / STEPS),
      [dx, dy] = [Math.sin(a), Math.cos(a)];
    return (
      Math.min(
        (1 - x * Math.sign(dx)) / Math.max(1e-6, Math.abs(dx)),
        (1 - y * Math.sign(dy)) / Math.max(1e-6, Math.abs(dy)),
      ) ** 2
    );
  });
  const part =
    slices.reduce((a, b) => a + b) / sizes.reduce((a, b) => a + b, 1e-9);
  let [i, sum, want] = [0, 0, 0];
  for (const size of sizes.slice(0, -1)) {
    want += size * part;
    while (i < STEPS - 1 && sum + slices[i] < want) sum += slices[i++];
    starts.push((i + clamp((want - sum) / slices[i])) / STEPS);
  }
  return starts;
}

export function cells() {
  /** Clockwise from the first border. */
  const list: Cell[] = [];
  let x = 1,
    clock = 0,
    phase = 0,
    moves = false;
  const s = {
    division: defaultSplit,
    /** The deck of each, in the same order as below. */
    decks: [] as number[],
    /** For each: where it begins, how strongly it is lit, and its size. The
     * second half of this and of what follows is how it was at the last drop:
     * signals.ts copies it there, so that a shard stays with one track. */
    at: new Float32Array(24),
    /** The point they meet at, from -1 to 1, where the first border runs, and
     * 0 to 1: how much more than two meet there. */
    meet: new Float32Array(8),
    /** Two linear colours for each. */
    inks: new Float32Array(48),
  };
  const inkOf = (c: Cell, { tints, key }: Voice) =>
    apart(
      list.filter((o) => o !== c).map((o) => o.ink),
      tints,
      c.deck,
      key,
    );

  type Voices = (Voice | undefined)[];
  function membership(voices: Voices) {
    for (const c of list) {
      const v = voices[c.deck];
      c.gone = !(v && v.id === c.id && v.stays);
    }
    voices.forEach((v, deck) => {
      if (!v?.joins || list.some((c) => c.deck === deck && !c.gone)) return;
      // Five at once: the newest waits until one of the old is out.
      if (list.length > 3) return;
      const c: Cell = {
        deck,
        id: v.id,
        size: 0,
        aim: -1,
        pull: 0,
        ink: [],
        of: "",
        gone: false,
      };
      if (!list.length) c.size = c.pull = 1;
      c.ink = inkOf(c, v);
      c.of = `${v.tints}/${v.key}`;
      // The first has the left, the second the right, the others the middle.
      list.splice(list.length > 1 ? list.length >> 1 : 1, 0, c);
    });
  }

  function sizesFor(voices: Voices, beats: number) {
    // --- How large. Full tracks are close, so small differences count.
    const top = Math.max(
      1e-6,
      ...list.map((c) => (c.gone ? 0 : voices[c.deck]!.loud)),
    );
    const want = list.map((c) =>
      c.gone ? 0 : Math.max(0.03, (voices[c.deck]!.loud / top) ** 1.6),
    );
    // Four have stopped and somebody wants in: the largest squeezes the rest.
    if (
      list.length > 3 &&
      list.every((c) => c.gone) &&
      voices.some((v) => v?.joins)
    )
      want[list.indexOf(list.reduce((a, b) => (b.size > a.size ? b : a)))] = 1;
    const all = want.reduce((a, b) => a + b, 0),
      by = 1 - Math.exp(-4 * beats);
    // With nobody left the last picture stands. A border does not move for
    // less than a twentieth of the picture: only the sound in it does.
    if (all) {
      const far = (x: "aim" | "pull", by: number) =>
        list.some((c, i) => Math.abs(want[i] / all - c[x]) > by);
      moves = far("aim", 0.05) || (moves && far("pull", 0.01));
      if (moves || list.some((c) => c.gone || c.aim < 0))
        list.forEach((c, i) => (c.aim = want[i] / all));
      for (const c of list) {
        c.pull += (c.aim - c.pull) * by;
        c.size += (c.pull - c.size) * by;
      }
    }
    return by;
  }

  function colours(voices: Voices, by: number) {
    for (let i = list.length - 1; i >= 0; i--)
      if (list[i].gone && (list[i].size < 0.004 || list.length === 1))
        list.splice(i, 1);
    for (const c of list) {
      const v = voices[c.deck];
      if (c.gone || !v) continue;
      // A cover can be read late.
      const of = `${v.tints}/${v.key}`;
      if (of === c.of) continue;
      const to = inkOf(c, v);
      c.ink = c.ink.map((a, n) => a + (to[n] - a) * by);
      if (c.ink.every((a, n) => Math.abs(a - to[n]) < 0.004)) c.of = of;
    }
  }

  function arrange(beats: number) {
    // --- Where. Two are parted by one straight border, wherever that is.
    // With more, the point where they meet stays clear of the logo.
    const sum = list.reduce((a, c) => a + c.size, 0) || 1,
      sizes = list.map((c) => c.size / sum),
      [one = 1, two = 0] = [...sizes].sort((a, b) => b - a),
      more = clamp((1 - one - two) / 0.12),
      first = sizes.findIndex((v) => v === one || v === two),
      pair = clamp((2 * sizes[first]) / (one + two) - 1, -0.94, 0.94);
    const goal = (list.length > 1 ? pair : 0.94) * (1 - more) || 0;
    x += (goal - x) * (list.length > 1 ? 1 - Math.exp(-6 * beats) : 1);
    const sway = more * Math.sin((clock * Math.PI) / 16);
    let y = LOW + 0.03 * sway,
      at = clamp(x + LEAN * y + 0.12 * sway, -0.97, 0.97),
      start = DOWN;
    const { mode, bars } = s.division;
    if (mode === "rotate" || mode === "drift") {
      // Integrate rather than multiplying an absolute clock by a new speed.
      phase = (phase + beats / (4 * bars)) % 1;
      const wave = Math.sin(phase * 2 * Math.PI);
      if (mode === "rotate") {
        start += phase;
        // The join travels around the centre, perpendicular to the first
        // ray. Keep it inside even when one track has nearly faded away.
        at = -x * Math.cos(start * 2 * Math.PI);
        y = x * Math.sin(start * 2 * Math.PI);
      } else {
        start += 0.065 * wave;
        y = LOW + 0.16 * Math.cos(phase * 2 * Math.PI);
        at = clamp(
          x + y * Math.tan(2 * Math.PI * start) + 0.23 * wave * more,
          -0.97,
          0.97,
        );
      }
    }
    s.meet.set([at, y, start, more]);
    s.at.fill(0, 0, 12);
    s.decks = list.map((c) => c.deck);
    borders(sizes, at, y, start).forEach((from, i) => {
      if (!list[i]) return;
      // Alone it leaves the picture its own colours.
      s.at.set([from, clamp((1 - sizes[i]) / 0.45), sizes[i]], i * 3);
      s.inks.set(list[i].ink, i * 6);
    });
  }

  return {
    state: s,
    /** The colours a deck wears here. */
    ink: (deck: number) =>
      list.findLast((c) => c.deck === deck && !c.gone)?.ink,
    /** Those of the largest. */
    main: () =>
      list.length
        ? list.reduce((a, b) => (b.size > a.size ? b : a)).ink
        : undefined,
    frame(
      beats: number,
      voices: (Voice | undefined)[],
      division = defaultSplit,
    ) {
      s.division = division;
      clock += beats;
      membership(voices);
      const by = sizesFor(voices, beats);
      colours(voices, by);
      arrange(beats);
    },
  };
}
