// The auto director on a made-up set: when it changes, to what, and how often
// it breaks the picture or lands the logo.
import assert from "node:assert/strict";
import { director, GROW, suits, WIPE } from "../src/shader/director.ts";

const ids =
  "glitch ink lens liquid logo orrery star terrain tunnel undertow".split(" ");
assert.deepEqual(Object.keys(suits).sort(), ids, "every scene has a place");
const spb = 60 / 174;

// Nobody is coming in.
const alone = {
  ...{ into: -1, share: 0, grow: 0, due: 99, dueSec: 99, intro: false },
  ...{ moments: 0, moment: "", momentDeck: -1, deck: 0 },
};

/** 128 bars: 16 of music, 16 of breakdown, a drop, then music to the end. */
function play(seed, { from = 0, on = 1, ready = () => ids, grid = true } = {}) {
  const direct = director(seed);
  const log = [];
  let plan,
    s = { kicks: 0, snares: 0, drops: 0 };
  for (let i = 0; i < 12000; i++) {
    const beat = i / 60 / spb + from;
    if (beat >= 512) break;
    const calm = beat >= 64 && beat < 128 ? 1 : 0,
      build = calm && beat >= 96 ? (beat - 96) / 32 : 0,
      whole = Math.floor(beat);
    if (whole !== s.whole && !calm)
      s =
        whole % 2
          ? { ...s, snares: s.snares + 1 }
          : { ...s, kicks: s.kicks + 1 };
    // One fill, in the middle of a phrase.
    if (beat >= 210 && beat < 210.7 && Math.floor(beat * 4) !== s.quarter)
      s = { ...s, kicks: s.kicks + 1 };
    s = { ...s, whole, quarter: Math.floor(beat * 4) };
    s.drops = beat >= 128 ? 1 : 0;
    plan = direct(
      {
        ...alone,
        ...s,
        ...{ calm, quiet: calm > 0, build, on },
        beat: grid ? beat : 0,
        time: i / 60,
        phrase: grid ? (beat % 64) / 64 : 0,
        bar: grid ? (beat % 4) / 4 : 0,
        dropAge: beat >= 128 ? beat - 128 : 999,
        deck: beat < 300 ? 0 : 1,
        ...(beat > 300 && { moments: 1, moment: "gone", momentDeck: 1 }),
      },
      ready(beat),
    );
    const last = log.at(-1);
    if (plan && plan.scene !== last?.scene)
      log.push({
        beat,
        scene: plan.scene,
        from: plan.from,
        kind: plan.kind,
        hits: [],
        logo: 0,
      });
    const now = log.at(-1);
    // A change starts from the old picture, never with a flash of the new one.
    if (plan?.from && plan.scene !== last?.scene) assert.ok(plan.mix < 0.05);
    if (plan?.force > 0 && !now.hits.includes(plan.seed))
      now.hits.push(plan.seed);
    if (plan?.stamp >= 0) now.logo = beat;
    if (plan?.from) assert.notEqual(plan.from, plan.scene);
    if (plan) assert.ok(plan.mix >= 0 && plan.mix <= 1);
  }
  return log;
}

for (let seed = 0; seed < 14; seed++) {
  const log = play(seed);
  log.slice(1).forEach(({ beat, scene, from, kind }, i) => {
    // It lands on an eight-bar line, or turns up for the drop's wind-up.
    const off = Math.min(beat % 32, 32 - (beat % 32));
    // or begins a few beats before the line, half as long again in a breakdown.
    assert.ok(off <= 10 || (beat > 111 && beat < 113), "changed at " + beat);
    assert.equal(from, log[i].scene);
    assert.ok(kind >= 1 && kind <= 9, "kind " + kind);
    assert.ok(kind !== GROW && kind !== WIPE, "a change through the logo");
    assert.notEqual(kind, log[i].kind, "the same change twice in a row");
    if (i > 1) assert.notEqual(scene, log[i - 1].scene, "came straight back");
  });
  const landing = log.findLast((c) => c.beat < 128);
  assert.ok(suits[landing.scene].includes("drop"), landing.scene);
  const next = log.find((c) => c.beat > 128);
  assert.ok(next.beat > 180, "a drop keeps its scene for sixteen bars");
  const seen = new Set(log.map((c) => c.scene)).size;
  assert.ok(seen >= 7, "only " + seen + " scenes were on");
  const hits = log.flatMap((c) => c.hits);
  assert.ok(hits.length >= 3 && hits.length < 24, hits.length + " glitches");
  assert.ok(
    hits.every((b) => b < 64 || b >= 128),
    "a breakdown stays whole",
  );
}
// Nothing moves on while nothing plays.
assert.equal(play(1, { on: 0 }).length, 1);
// A track without a grid still changes now and then.
assert.ok(play(1, { grid: false }).length >= 3);
// Scenes that are still compiling wait their turn, and none is no crash.
const slow = play(1, { ready: (beat) => (beat < 40 ? [] : ids.slice(0, 2)) });
assert.ok(slow[0].beat >= 40);
assert.ok(slow.every((c) => ids.slice(0, 2).includes(c.scene)));
// The hit breaks the picture when a drop arrives out of nowhere.
{
  const direct = director(1);
  const s = {
    ...alone,
    calm: 0,
    build: 0,
    on: 1,
    kicks: 0,
    snares: 0,
    deck: 0,
    bar: 0,
    dropAge: 999,
  };
  direct({ ...s, beat: 0, time: 0, phrase: 0.1, drops: 0 }, ids);
  const was = direct({ ...s, beat: 20, time: 7, phrase: 0.4, drops: 0 }, ids);
  const now = direct(
    { ...s, beat: 20.1, time: 7.1, phrase: 0.4, drops: 1, dropAge: 0 },
    ids,
  );
  assert.notEqual(now.scene, was.scene);
  assert.ok(now.from === was.scene && now.mix >= 0.6 && now.flew === 0);
}
console.log(
  "Director: phrase changes, drops, glitches, silence and slow starts passed",
);
