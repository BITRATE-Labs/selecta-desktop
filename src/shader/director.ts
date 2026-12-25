// The auto director: which scene is on, when it changes and how. It reads the
// signals only, so a take always plays the same, and it uses no browser APIs:
// Tests/shader-director.mjs runs it directly.
import type { Signal } from "./signals";

/** Parts of a track, named like the clip cues in Visuals. */
export type Part = "breakdown" | "build" | "drop" | "steady";
/** Where each scene is at its best. A scene that is not listed suits any. */
export const suits: Record<string, Part[]> = {
  terrain: ["drop", "breakdown"],
  liquid: ["drop", "breakdown", "steady"],
  logo: ["breakdown", "steady"],
  tunnel: ["steady", "drop"],
  glitch: ["steady", "drop"],
  undertow: ["steady", "drop", "breakdown"],
};

/** Scenes only the DJ puts on. The Director, Next and Auto pass them by. */
export const avoided = new Set(["wild"]);

export const MELT = 1,
  TEAR = 2,
  DISSOLVE = 3,
  WIPE = 4;
/** Beats each change takes. */
const lengths = [0, 4, 2, 8, 4];

/** What the mixer draws for one picture. */
export type Plan = {
  scene: string;
  /** The scene on its way out, and how far the change is, 0 to 1. */
  from?: string;
  kind: number;
  mix: number;
  /** A glitch over the picture: which of four, a seed, and 1 falling to 0. */
  glitch: number;
  seed: number;
  force: number;
  /** Beats since the logo landed on the picture, or -1. */
  stamp: number;
};
export const fixed = (scene: string): Plan => ({
  ...{ scene, kind: 0, mix: 1 },
  ...{ glitch: 0, seed: 0, force: 0, stamp: -1 },
});

/** The same order on every page that is open today, another one tomorrow. */
const today = () => Math.floor(Date.now() / 864e5);
export function director(seed = today()) {
  const off = new Map<string, number>();
  let scene = "",
    from: string | undefined,
    kind = 0,
    began = 0,
    beganAt = 0,
    changes = 0,
    drops = -1,
    deck = -1,
    bar = 0,
    hits = 0,
    snares = 0,
    recent: number[] = [],
    glitch = 0,
    glitchAt = -9,
    glitchBeat = -99,
    owed = false,
    coming = false,
    logoAt = -999;

  /** The scene that suits this part and has been off for longest. */
  function pick(ids: string[], to: Part) {
    const others = ids.filter((id) => id !== scene);
    const fit = others.filter(
      (id) =>
        (suits[id]?.includes(to) ?? true) ||
        // A long run without a drop still gets to see everything.
        changes - (off.get(id) ?? 0) >= 8,
    );
    const list = fit.length ? fit : others;
    // Scenes nobody has seen yet take turns by the day's seed.
    const order = (id: string) =>
      off.get(id) ?? -100 + ((ids.indexOf(id) * 5 + seed) % 7);
    return list.reduce((a, b) => (order(b) < order(a) ? b : a), list[0]);
  }
  function change(s: Signal, ids: string[], to: Part, how: number) {
    const next = pick(ids, to);
    if (!next) return;
    off.set(scene, ++changes);
    from = how ? scene : undefined;
    scene = next;
    kind = how;
    began = s.beat;
    beganAt = s.time;
    if (how === WIPE) logoAt = s.beat;
  }

  /** `ids` are the scenes this machine has ready. */
  return (s: Signal, ids: string[]): Plan | undefined => {
    ids = ids.filter((id) => !avoided.has(id));
    if (!ids.length) return;
    if (!ids.includes(scene)) {
      scene = "";
      from = undefined;
      scene = pick(ids, s.calm > 0.5 ? "breakdown" : "steady");
      began = s.beat;
      beganAt = s.time;
    }
    const landed = drops >= 0 && s.drops > drops;
    drops = s.drops;
    const since = s.beat - began,
      at = s.phrase * 64;
    // Beats, or the clock where there is no grid to count.
    const done = () =>
      Math.max(s.beat - began, (s.time - beganAt) * 1.5) / lengths[kind];
    if (from && done() >= 1) from = undefined;
    if (from && !ids.includes(from)) from = undefined;

    if (s.build < 0.2 && !landed) coming = false;
    if (s.on > 0.5) {
      // Melt, tear and logo take turns. With the drums gone it dissolves.
      const turn = [MELT, WIPE, TEAR][changes % 3],
        how = s.calm > 0.75 ? DISSOLVE : turn;
      // A drop has sixteen bars to itself. After that, eight are enough.
      const line = s.dropAge > 48 ? 32 : 64;
      const free = !from && since > 14;
      if (landed) {
        // Nobody saw this one coming: cut on the hit.
        if (!coming && free) change(s, ids, "drop", 0);
      } else if (s.build > 0.5 && !coming) {
        // Four bars out, so the drop scene does its own wind-up and burst.
        coming = true;
        // With the drop nearly here there is only time to tear.
        if (free) change(s, ids, "drop", at % 16 > 10 ? TEAR : turn);
      } else if (
        since >= 28 &&
        s.build < 0.36 &&
        at % line >= line - lengths[how] / 2
      ) {
        // Half before the phrase line and half after it.
        change(s, ids, s.calm > 0.5 ? "breakdown" : "steady", how);
      } else if (s.time - beganAt > 45 && since < 32)
        // No beat grid, so no phrases. Change now and then anyway.
        change(s, ids, s.calm > 0.5 ? "breakdown" : "steady", turn);
    }

    // Three drums inside a beat are a fill. Those, and the snares that close a
    // sixteen-bar phrase, may break the picture. Then it rests for four bars.
    const all = s.kicks + s.snares;
    if (all !== hits) {
      recent = [...recent.slice(-2), s.beat];
      const fill = recent.length > 2 && s.beat - recent[0] < 1.05,
        close = s.snares !== snares && at >= 60;
      const rested =
        s.beat - glitchBeat > 16 || (close && s.beat - glitchBeat > 1.5);
      if ((fill || close) && rested && s.calm < 0.3 && !from) {
        glitch = (glitch % 4) + 1;
        glitchAt = s.time;
        glitchBeat = s.beat;
      }
      hits = all;
      snares = s.snares;
    }
    const age = s.time - glitchAt;
    const force =
      scene !== "glitch" && age < 0.3 ? Math.max(0, 1 - age / 0.3) : 0;

    // The logo lands when another deck takes over, on the next bar, and not
    // more often than every 32 bars.
    if (s.deck !== deck) {
      owed = deck >= 0 && s.on > 0.5;
      deck = s.deck;
    }
    if (s.bar < bar - 0.5 && owed && !from && s.calm < 0.3) {
      owed = false;
      if (scene !== "logo" && s.beat - logoAt > 128) logoAt = s.beat;
    }
    bar = s.bar;
    const stamp = s.beat - logoAt;
    return {
      ...{ scene, from, kind: from ? kind : 0 },
      mix: from ? Math.min(1, done()) : 1,
      ...{ glitch, seed: glitchBeat, force },
      stamp: kind === WIPE && logoAt === began ? -1 : stamp < 4 ? stamp : -1,
    };
  };
}
