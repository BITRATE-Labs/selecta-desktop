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
  lens: ["drop", "breakdown"],
  orrery: ["breakdown", "steady"],
  ink: ["steady", "drop"],
  star: ["drop", "steady", "breakdown"],
};

export const MELT = 1,
  TEAR = 2,
  DISSOLVE = 3,
  /** The camera flies into something round in the old picture. */
  THROUGH = 6,
  /** The old picture is liquid and drains into a point of the new one. */
  POUR = 7,
  /** The old picture is a pane of glass. */
  SHATTER = 8,
  /** Broken video: the old blocks move as the new picture does. */
  MOSH = 9,
  /** A double: the new picture closes in from the outside of every cell. */
  TWIN = 10;
/** What has a hole to fly into. */
const holes = ["tunnel", "lens", "star", "orrery", "terrain"];
/** The changes that suit a pair of scenes, the best one first. */
function between(a: string, b: string, quiet: boolean, waits: boolean) {
  const round = holes.includes(a) && holes.includes(b);
  // Waiting for a drop it stands half open for bars: only these bear that.
  if (waits)
    return [
      ...(round ? [THROUGH, SHATTER] : [SHATTER, POUR]),
      ...(holes.includes(a) ? [THROUGH] : []),
    ];
  const fluid = ["ink", "liquid", "undertow"];
  return [
    ...(a === "glitch" || b === "glitch" ? [MOSH] : []),
    ...(a === "logo" || b === "logo" ? [SHATTER] : []),
    ...(a === "tunnel" || a === "lens" || round ? [THROUGH] : []),
    ...(fluid.includes(a) || b === "lens" || b === "star" ? [POUR] : []),
    ...(quiet ? [DISSOLVE] : []),
    ...(a === "liquid" ? [TEAR, MELT] : [MELT, TEAR]),
    ...[SHATTER, MOSH, DISSOLVE],
  ];
}

/** Bars from one change to the next. 0 is Off: only a person changes it. */
export const paces = [0, 8, 16, 32, 64] as const;
/** What the DJ sets in Visuals. */
export type Direction = {
  division?: import("./cells.ts").DeckSplit;
  every: number;
  /** The scenes a person switched on or off. The others are as shipped. */
  uses: Record<string, boolean>;
  /** The scene a person asked for last, and how often anyone has asked. */
  scene?: string | null;
  asked: number;
};
export const usual: Direction = { every: 8, uses: {}, asked: 0 };

/** What the mixer draws for one picture. */
export type Plan = {
  scene: string;
  /** What it would choose now, if it may. */
  next?: string;
  /** The scene on its way out, and how far the change is, 0 to 1. */
  from?: string;
  kind: number;
  mix: number;
  /** It opens for a drop that can still be called off. */
  opens: boolean;
  /** A double: how far its cells have closed in, 1 at the hit. */
  close: number;
  /** Beats since the hit threw this change open, or -1. */
  flew: number;
  /** The hit came from a deck that was on its way in: light it in its colour. */
  tinted: boolean;
  /** A glitch over the picture: which of four, a seed, and 1 falling to 0. */
  glitch: number;
  seed: number;
  force: number;
};
export const fixed = (scene: string): Plan => ({
  ...{ scene, kind: 0, mix: 1, opens: false, flew: -1, tinted: false },
  ...{ glitch: 0, seed: 0, force: 0, close: 0 },
});

/** The same order on every page that is open today, another one tomorrow. */
const today = () => Math.floor(Date.now() / 864e5);
export function director(seed = today()) {
  const off = new Map<string, number>();
  /** When each kind of change was used last, so that all get their turn. */
  const used: number[] = [];
  let scene = "",
    from: string | undefined,
    kind = 0,
    began = 0,
    beganAt = 0,
    /** Beats it takes, or what steers it: a wind-up, a drop close by. */
    lasts = 8,
    steer: "" | "wind" | "soon" = "",
    /** How far it is, and how far it was when the drop hit it, and when. */
    far = 0,
    thrown = 0,
    flewAt = NaN,
    dueAt = 8,
    close = 0,
    twinAt = -99,
    // Whose colours the picture wears.
    room = -1,
    changes = 0,
    drops = -1,
    bar = 0,
    hits = 0,
    snares = 0,
    recent: number[] = [],
    glitch = 0,
    glitchAt = -9,
    glitchBeat = -99,
    torn = false,
    coming = false,
    tinted = false,
    moments = -1,
    grown = 0,
    // What to go back to when a wind-up is called off.
    held: (() => void) | undefined,
    // A person's choice waits only for a change that is under way.
    wanted = "",
    asked = -1,
    hurry = 0,
    before = 0,
    beatWas = 0;

  /** The scene that suits this part and has been off for longest. */
  function pick(ids: string[], to: Part, winds = false) {
    // Collapse is next to nothing just before a drop: no picture to open on.
    const others = ids.filter(
      (id) => id !== scene && !(winds && id === "star" && ids.length > 2),
    );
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
  /** Without `how` the pair decides. */
  function change(
    s: Signal,
    ids: string[],
    to?: Part,
    { how, beats = 8, by = "" as typeof steer } = {} as {
      how?: number[];
      beats?: number;
      by?: typeof steer;
    },
  ) {
    // Without a part of the track, the first one is what somebody asked for.
    const next = to ? pick(ids, to, !!by) : ids[0];
    if (!next) return;
    // Of what suits, the one nobody has seen for longest. New ones take turns
    // by the day's seed.
    const list = how ?? between(scene, next, s.quiet, by === "wind"),
      last = (k: number) =>
        used[k] ?? -1 - (((k + 3) * ((seed % 96) + 5)) % 101);
    const as =
      by && s.twin ? TWIN : list.reduce((a, b) => (last(b) < last(a) ? b : a));
    const was = { scene, kind, began, beganAt, changes, seen: off.get(scene) },
      turn = used[as];
    held =
      by === "wind"
        ? () => {
            ({ scene, kind, began, beganAt, changes } = was);
            if (was.seen === undefined) off.delete(scene);
            else off.set(scene, was.seen);
            used[as] = turn;
            from = held = undefined;
          }
        : undefined;
    off.set(scene, ++changes);
    from = scene;
    scene = next;
    kind = as;
    used[as] = changes;
    began = s.beat;
    beganAt = s.time;
    lasts = beats;
    steer = by;
    far = hurry = 0;
    flewAt = NaN;
    dueAt = Math.max(1, s.due);
  }

  /** `ids` are the scenes it may choose, and `ready` all that this machine can
   * draw: one that a person picked, or has just switched off, may be on. */
  return (
    s: Signal,
    ids: string[],
    { every, scene: ask, asked: asks }: Omit<Direction, "uses"> = usual,
    ready = ids,
  ): Plan | undefined => {
    if (!ready.length) return;
    const part = s.quiet ? "breakdown" : "steady";
    if (asked !== asks) wanted = ask ?? "";
    asked = asks;
    if (!ready.includes(scene)) {
      from = held = undefined;
      scene = "";
      scene = ready.includes(wanted)
        ? wanted
        : pick(ids.length ? ids : ready, part);
      began = s.beat;
      beganAt = s.time;
    }
    const landed = drops >= 0 && s.drops > drops;
    drops = s.drops;
    const since = s.beat - began;
    // Beats, or the clock where there is no grid to count.
    const passed = Math.max(0, Math.min(1, s.beat - beatWas));
    beatWas = s.beat;
    if (from && landed) {
      // The hit throws it open, and what is left of the old picture flies.
      held = undefined;
      steer = "";
      flewAt = began = s.beat;
      beganAt = s.time;
      thrown = far;
    }
    // Off, or a click on what is on screen: what had begun to open closes.
    const stay = !every || (!!held && wanted === from);
    if (held && far < 0.04 && (!s.grow || stay)) held();
    // The second track came up when this had hardly begun.
    if (from && steer && s.twin && far < 0.1) kind = TWIN;
    if (from && !Number.isNaN(flewAt)) {
      const left = 1 - Math.min(1, (s.beat - flewAt) / 2);
      far = 1 - (1 - thrown) * left * left;
    } else if (steer === "wind") {
      // A third of the way by the last bar, three quarters by the hit.
      const near = Math.max(0, 1 - s.due / 4);
      const to =
        +!stay *
        Math.min(0.75, Math.min(s.grow, since * 0.12) + 0.4 * near ** 1.5);
      far += (to - far) * (1 - Math.exp(-6 * passed));
    } else if (steer === "soon" && s.due < 8)
      far += Math.min(
        0.6 * passed,
        Math.max(0, 0.75 * (1 - s.due / dueAt) - far),
      );
    else if (steer === "soon")
      // Called off: it is half done, so it completes.
      far = Math.min(1, far + passed / 4);
    else if (from) far = Math.max(since, (s.time - beganAt) * 1.5) / lasts;
    if (wanted && from && !(held && stay)) {
      hurry += Math.max(0, Math.min(0.1, s.time - before)) * 2.5;
      far = Math.min(1, far + hurry);
    }
    if (from && far >= 1) from = held = undefined;
    if (from && !ready.includes(from)) from = held = undefined;
    if (!from && ready.includes(wanted)) {
      if (wanted !== scene) change(s, [wanted], undefined, { beats: 2 });
      // It is on already, and stays as long as a new one would.
      else [began, beganAt] = [s.beat, s.time];
      wanted = "";
    }
    // The cells of a double close in over whatever is on, as fast as they must.
    // A few pictures around the beat the count says nothing.
    if (s.twin) twinAt = s.beat;
    const inward =
      from && kind === TWIN && Number.isNaN(flewAt)
        ? far / 0.75
        : s.twin
          ? 1 - s.twinDue / 4
          : s.beat - twinAt < 0.6
            ? close
            : 0;
    close = landed
      ? 0
      : close +
        (Math.max(0, Math.min(1, inward)) - close) *
          (1 - Math.exp(Math.min(0, before - s.time) / 0.1));
    const at = s.phrase * 64;
    const news = moments >= 0 && s.moments > moments ? s.moment : "";
    moments = s.moments;
    if (landed) tinted = !!s.entered;
    if (news) room = s.momentDeck;
    else if (room < 0) room = s.deck;

    if (s.build < 0.2 && s.due > 8 && !landed) coming = false;
    if (s.on > 0.5) {
      // A drop has sixteen bars to itself. After that, eight can be enough.
      const line = s.dropAge > 48 && every < 16 ? 32 : 64;
      // A drop, a cut or a new track need not wait for all of it.
      const free = !from && !!every && since > (every > 8 ? 2 * every : 14);
      const barLine = s.bar < bar - 0.5;
      const beats = s.quiet ? 16 : 8;
      if (landed) {
        // Nobody saw this one coming: the hit itself breaks the old picture,
        // and it is as far gone at once as if it had been opening all along.
        if (!coming && free) {
          change(s, ids, "drop", { how: [SHATTER, TEAR, MOSH] });
          flewAt = s.beat;
          far = thrown = 0.6;
        }
      } else if (news === "cut" && free) {
        // As quick as the fader was, and it starts on this very picture.
        const how = changes % 2 ? [MOSH, SHATTER, TEAR] : [SHATTER, MOSH, TEAR];
        change(s, ids, part, { how, beats: 1 });
      } else if (s.grow > 0 && !held) {
        // A new track is in its build-up over this one: open its scene inside.
        // From three bars out there is no time left to look at it.
        if (free && s.dueSec > 1 && (!grown || barLine))
          change(s, ids, "drop", { by: "wind" });
      } else if (
        ((s.build > 0.5 && s.dueSec === 99) || (s.due < 6.3 && s.due > 2)) &&
        !coming &&
        // Unless a wind-up of its own is on its way.
        !(s.intro && s.grow > 0)
      ) {
        // Four bars out, so the drop scene does its own wind-up and burst. With
        // the drop closer than that, the change takes the beats that are left.
        coming = true;
        if (free) change(s, ids, "drop", { by: s.due < 8 ? "soon" : "" });
      } else if (
        !from &&
        !!every &&
        since >= 4 * every - 4 &&
        s.build < 0.36 &&
        // Leave the picture alone when a drop is about to change it.
        s.due > 8 &&
        (s.dueSec > (s.quiet ? 17 : 10.5) || (s.grow === 0 && s.into < 0)) &&
        at % line >= line - 0.6 * beats
      ) {
        // Halfway about on the phrase line.
        change(s, ids, part, { beats });
      } else if (!from && every && s.time - beganAt > 5.6 * every && since < 32)
        // No beat grid, so no phrases. Change now and then anyway.
        change(s, ids, part);
    }

    // Three drums inside a beat are a fill. Those, and the snares that close a
    // sixteen-bar phrase, may break the picture. Then it rests for four bars.
    const all = s.kicks + s.snares;
    if (all !== hits) {
      recent = [...recent.slice(-2), s.beat];
      const fill = recent.length > 2 && s.beat - recent[0] < 1.05,
        close = s.snares !== snares && at >= 56;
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
    // The bass changes hands, or a cut that comes too soon after the last: the
    // picture stays and tears. A double drop breaks as hard as it can.
    if (news === "swap") torn = true;
    if (
      (torn && s.bar < bar - 0.5 && !from) ||
      (news === "cut" && s.beat !== began) ||
      news === "double"
    ) {
      torn = false;
      glitch = news === "double" ? 2 : 1;
      glitchAt = s.time;
      glitchBeat = s.beat;
    }
    const age = s.time - glitchAt;
    const force =
      scene !== "glitch" && !from && age < 0.3 ? Math.max(0, 1 - age / 0.3) : 0;

    const soon = s.due < 8 || s.grow > 0;
    before = s.time;
    bar = s.bar;
    grown = s.grow;
    return {
      ...{ scene, from, kind: from ? kind : 0 },
      next: every ? pick(ids, soon ? "drop" : part, soon) : undefined,
      mix: from ? Math.max(0, Math.min(1, far)) : 1,
      opens: !!held,
      close: close < 0.01 ? 0 : close,
      flew: from && !Number.isNaN(flewAt) ? s.beat - flewAt : -1,
      tinted,
      ...{ glitch, seed: glitchBeat, force },
    };
  };
}
