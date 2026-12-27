// The auto director on a made-up set: when it changes, to what, and how often
// it breaks the picture.
import assert from "node:assert/strict";
import console from "node:console";
import { URL } from "node:url";
import { readdirSync } from "node:fs";
import { director, paces, suits } from "../src/shader/director.ts";

const ids =
  "glitch ink lens liquid logo orrery star terrain tunnel undertow".split(" ");
const shipped = (dir, ending) =>
  readdirSync(new URL("../src/shader/" + dir + "/", import.meta.url))
    .filter((file) => file.endsWith(ending))
    .map((file) => file.slice(0, -ending.length))
    .sort();
assert.deepEqual(shipped("scenes", ".ts"), ids, "shipped scenes");
const pictures = shipped("pictures", ".webp").filter(
  (id) => id !== "show" && !id.startsWith("laptop-"),
);
assert.deepEqual(pictures, ids, "visual tiles");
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
      });
    const now = log.at(-1);
    // A change starts from the old picture, never with a flash of the new one.
    if (plan?.from && plan.scene !== last?.scene) assert.ok(plan.mix < 0.05);
    if (plan?.force > 0 && !now.hits.includes(plan.seed))
      now.hits.push(plan.seed);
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

function setFrame(base, beat, moments) {
  const left = 128 - (beat % 256),
    calm = left > 0 && left <= 64 ? 1 : 0;
  return {
    ...base,
    beat,
    time: beat * spb,
    calm,
    quiet: !!calm,
    phrase: (beat % 64) / 64,
    bar: (beat % 4) / 4,
    build: calm && left < 32 ? 1 - left / 32 : 0,
    due: left > 0 && left < 8 ? left : 99,
    drops: Math.floor((beat + 128) / 256),
    dropAge: beat < 128 ? 999 : (beat - 128) % 256,
    moments,
    moment: moments ? "cut" : "",
  };
}

/** A long set at 174 BPM: a breakdown and a drop every 64 bars, a cut to
 * another deck now and then, at ten pictures a second. */
function long(steer, { beats = 26000, allowed = ids, all = ids } = {}) {
  const direct = director(3),
    base = { ...alone, on: 1, kicks: 0, snares: 0 };
  const changes = [];
  let was,
    moments = 0;
  for (let i = 0; i * 0.29 < beats; i++) {
    const beat = i * 0.29;
    if (Math.floor(beat / 700) !== Math.floor((beat - 0.29) / 700)) moments++;
    const plan = direct(
      setFrame(base, beat, moments),
      allowed,
      steer(beat),
      all,
    );
    if (plan.scene !== was) changes.push({ beat, ...plan });
    was = plan.scene;
  }
  return changes;
}
// A saved manual choice can outlive a scene.
const retired = long(() => ({ every: 0, asked: 1, scene: "retired" }), {
  allowed: [],
  beats: 64,
});
assert.equal(retired.length, 1);
assert.ok(ids.includes(retired[0].scene));

// How often it changes is what the DJ chose: never less than half of it apart,
// and about that far in the middle. Off is off, through every drop and cut.
for (const every of paces) {
  const changes = long(() => ({ every, asked: 0 }));
  if (!every) {
    assert.equal(changes.length, 1, "it changed while Off");
    continue;
  }
  const bars = changes
    .slice(2)
    .map((c, i) => (c.beat - changes[i + 1].beat) / 4)
    .sort((a, b) => a - b);
  const middle = bars[bars.length >> 1];
  assert.ok(changes.length > 60, changes.length + " changes");
  assert.ok(bars[0] >= every / 2 - 4.5 && bars[0] > 3.4, `${bars[0]} bars`);
  assert.ok(
    middle > every * 0.7 && middle < every * 1.6,
    `${every}: ${middle}`,
  );
}
// A visual that is switched off is never chosen, and with one left it stays.
{
  const allowed = ["ink", "lens", "star"];
  const seen = new Set(
    long(() => ({ every: 8, asked: 0 }), { allowed }).map((c) => c.scene),
  );
  assert.deepEqual([...seen].sort(), allowed);
  const one = long(() => ({ every: 8, asked: 0 }), { allowed: ["ink"] });
  assert.deepEqual(
    one.map((c) => c.scene),
    ["ink"],
  );
}
// What a person asks for is there within three beats, with a transition, from
// any moment and also when the Director may not choose it. Off stays there.
for (const every of [0, 8]) {
  const all = [...ids, "manual"],
    order = ["lens", "manual", "ink", "manual", "star"];
  const n = (beat) => Math.floor(beat / 777) + 1;
  const changes = long(
    (beat) => ({ every, scene: order[n(beat) % 5], asked: n(beat) }),
    { all, beats: 777 * 60 },
  );
  if (!every) assert.equal(changes.length, 60);
  for (let i = 2; i <= 60; i++) {
    const at = (i - 1) * 777,
      next = changes.find((c) => c.beat >= at && c.scene === order[i % 5]);
    const on = changes.findLast((c) => c.beat < at).scene === order[i % 5];
    assert.ok(on || next.beat - at < 3, `${every}: ${next?.beat - at} beats`);
    if (!on) assert.ok(next.from && next.kind, "a hard cut");
  }
}
// Kept in a wind-up, the visual on screen stays: what had begun to open closes
// again and the other one never takes over. A click on it does the same.
for (const every of [0, 8]) {
  const direct = director(1),
    far = [];
  let first, plan;
  for (let i = 0; i < 700; i++) {
    const beat = 40 + i / 20,
      kept = beat > 64;
    plan = direct(
      {
        ...{ ...alone, calm: 0, build: 0, on: 1, kicks: 0, snares: 0 },
        ...{ beat, time: beat * spb, drops: 0, dropAge: 999 },
        ...{ phrase: (beat % 64) / 64, bar: (beat % 4) / 4 },
        ...(beat < 72 && beat > 56 && { grow: 0.5, due: 80 - beat, dueSec: 5 }),
      },
      ids,
      { every: kept ? every : 8, scene: kept ? first : "", asked: +kept },
    );
    first ??= plan.scene;
    if (kept && plan.from) far.push(plan.mix);
    if (kept && beat < 65.5 && plan.from) assert.equal(plan.from, first);
    if (beat > 65.5 && beat < 68) assert.equal(plan.scene, first);
  }
  assert.ok(far.length > 2 && far[0] > 0.1, "nothing was opening");
  assert.ok(Math.max(...far.slice(0, 20)) <= far[0], `${every}: it went on`);
}
// The next one is known, and it is the one that comes unless a drop does.
{
  const direct = director(5);
  const s = { ...alone, calm: 0, build: 0, on: 1, kicks: 0, snares: 0 };
  let next, was;
  for (let i = 0; i < 4000; i++) {
    const beat = i / 10;
    const at = { phrase: (beat % 64) / 64, bar: (beat % 4) / 4, drops: 0 };
    const now = { ...s, ...at, beat, time: beat * spb, dropAge: 999 };
    const plan = direct(now, ids);
    if (was && plan.scene !== was) assert.equal(plan.scene, next);
    ({ next } = plan);
    was = plan.scene;
    assert.notEqual(next, was);
  }
}
console.log(
  "Director: phrase changes, drops, glitches, silence and slow starts passed",
);
