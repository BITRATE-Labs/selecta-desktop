// The logo travels: it never jumps from one picture to the next while anyone
// can see it. And the show changes scene with real transitions, on time.
// Over a made-up set, and over recorded ones where they are cut.
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { Body } from "../src/shader/body.ts";
import {
  director,
  GROW,
  suits,
  TWIN,
  wears,
  WIPE,
} from "../src/shader/director.ts";
import { replay } from "../src/shader/replay.ts";
import { listener } from "../src/shader/signals.ts";
import { music } from "../src/stage-music.ts";

const ids = Object.keys(suits).sort();
const places = {};
for (const id of ids) {
  const { default: scene } = await import(`../src/shader/scenes/${id}.ts`);
  places[id] = scene.place;
}
// 16:9, with a wide logo, a square one and Selecta's.
const rooms = [
  [16 / 9, 1.63, 0.49],
  [16 / 9, 0.82, 0.82],
  [16 / 9, 1.09, 0.82],
  [9 / 16, 0.52, 0.16],
];
/** The most it may move in a sixtieth of a second: across or up, in half
 * picture heights; in size, as a share of it or outright; and in radians. */
const PLACE = 0.045,
  SIZE = 0.065,
  LEAN = 0.053;
let fastest = [0, 0, 0],
  seen = 0,
  whole = 0;

/** One director and one logo over a list of signals, one a frame. */
function show(signals, seed, room, name) {
  const direct = director(seed, true),
    body = new Body();
  const log = [];
  let was,
    over = 0;
  signals.forEach((s, i) => {
    const plan = direct(s, ids);
    body.step(
      ...[(i * 1000) / 60, s, plan, room],
      ...[places[plan.scene]?.(s), places[plan.from]?.(s), [0.5, 0.2, 0.3]],
    );
    const now = [...body.look];
    // The window of a wipe flies at the lens; it is the change itself.
    const wipe = plan.from && plan.kind === WIPE;
    if (was && was[6] > 0.05 && now[6] > 0.05) {
      const grew = Math.abs(now[2] - was[2]);
      const step = [
        Math.hypot(now[0] - was[0], now[1] - was[1]),
        wipe || now[2] > 1.7 ? 0 : Math.min(grew, grew / now[2]),
        Math.abs(now[3] - was[3]),
      ];
      seen++;
      const at = `${name} seed ${seed} at ${(i / 60).toFixed(2)} s`;
      assert.ok(step[0] <= PLACE, `${at}: it jumps by ${step[0]}`);
      assert.ok(step[1] <= SIZE, `${at}: its size jumps by ${step[1]}`);
      assert.ok(step[2] <= LEAN, `${at}: it tips by ${step[2]}`);
      fastest = fastest.map((x, k) => Math.max(x, step[k]));
      // At rest all of it is in the picture.
      if (now[2] <= 1) {
        const [wide, w, h] = room;
        if (
          Math.abs(now[0]) + w * now[2] < wide + 0.06 &&
          Math.abs(now[1]) + h * now[2] < 1.1
        )
          whole++;
        else whole -= 4;
      }
    }
    // One logo at a time, but for the change that flies through it. It gets
    // a second and a half to leave.
    const mine = plan.from && plan.mix < 0.5 ? plan.from : plan.scene;
    const own = wears(mine) && !(plan.from && [GROW, WIPE].includes(plan.kind));
    over = own && !s.hush && now[6] > 0.05 ? over + 1 : 0;
    assert.ok(over < 90, `${name} seed ${seed}: two logos at ${i / 60}`);
    // It never comes or goes in one picture either.
    if (was) assert.ok(Math.abs(now[6] - was[6]) < 0.12 || was[2] > 6, name);
    assert.ok(now.every(Number.isFinite), name);
    was = now;
    log.push(plan);
  });
  return log;
}

/** Music, a breakdown, a drop, and hits on every beat, at 174 BPM. */
function made() {
  const base = { ...listener().feed.signal };
  return Array.from({ length: 60 * 88 * 2 }, (_, i) => {
    const beat = (i * 174) / 3600,
      left = 128 - (beat % 256),
      calm = left > 0 && left <= 64 ? 1 : 0,
      hits = Math.floor(beat / 2);
    return {
      ...base,
      ...{ time: i / 60, beat, phase: beat % 1, bar: (beat % 4) / 4, on: 1 },
      ...{ phrase: (beat % 64) / 64, phraseIndex: Math.floor(beat / 64) },
      ...{ calm, quiet: !!calm, due: left > 0 && left < 8 ? left : 99 },
      ...{ build: calm && left < 32 ? 1 - left / 32 : 0, punch: 1 },
      ...{ kicks: hits, snares: Math.floor((beat + 1) / 2) },
      ...{ kick: 0.9, snare: 0.9, drops: Math.floor((beat + 128) / 256) },
      dropAge: beat < 128 ? 999 : (beat - 128) % 256,
    };
  });
}
const set = made();
for (let seed = 0; seed < 8; seed++)
  for (const room of rooms) show(set, seed, room, "made up");

// --- Recorded sets: how much of the show is a real transition.
const folder = new URL("../work/slices/", import.meta.url);
let [pictures, moving, cuts, changes, hits, doubles] = [0, 0, 0, 0, 0, 0];
const kinds = new Set();
const lengths = [];
for (const name of existsSync(folder) ? readdirSync(folder) : []) {
  const file = new URL(name + "/slice.json", folder);
  // The owner's own mixing, and one long scripted set.
  if (!existsSync(file) || !/^(real-|s4$)/.test(name)) continue;
  const slice = JSON.parse(readFileSync(file, "utf8"));
  Object.assign(music, { decks: [], lead: -1, showBeat: 0, playing: false });
  const sound = replay(slice),
    signals = Array.from({ length: Math.floor(slice.seconds * 60) }, (_, i) => {
      const { signal, sides } = sound.at((i * 1000) / 60);
      return { ...signal, sides: [...sides] };
    });
  // Every double lights its two tracks, each on a side of its own.
  const twice = signals.flatMap((s, i) =>
    s.moment === "double" && i && s.moments > signals[i - 1].moments ? [i] : [],
  );
  for (const f of twice) {
    const { sides } = signals[f];
    assert.ok(sides.every(Number.isFinite), name);
    assert.ok(
      Math.hypot(...[0, 1, 2].map((k) => sides[k] - sides[k + 6])) > 0.3,
      `${name}: two sides in one colour`,
    );
    assert.equal(signals[f].pair, 1, name + ": no pair at " + f / 60);
    const seen = signals.findIndex((s, i) => i > f - 80 && s.twin);
    const from = signals[f - 1].pair
      ? f - 20 // a third track had a beat to take its side
      : seen < 0
        ? f
        : Math.min(seen, f);
    for (let i = from; i < f + 60; i++)
      sides.forEach((x, k) =>
        assert.ok(
          Math.abs(x - signals[i].sides[k]) < 0.05,
          `${name}: a side turned at ${i / 60}`,
        ),
      );
  }
  for (let seed = 0; seed < 20; seed++) {
    const log = show(signals, seed, rooms[0], name);
    let began = 0;
    for (const f of twice) {
      doubles++;
      // However late it is known, the halves close in before it hits.
      const known = signals.slice(f - 12, f).filter((s) => s.twin).length;
      assert.ok(known > 5, name + " never knew");
      assert.ok(log[f - 1].close > 0.6, `${name}: ${log[f - 1].close}`);
      assert.equal(log[f].close, 0, name);
    }
    for (const p of log) if (p.from) kinds.add(p.kind);
    for (let i = 1; i < log.length; i++) {
      const [a, b] = [log[i - 1], log[i]];
      pictures++;
      if (b.from) moving++;
      if (b.scene !== a.scene && a.from !== b.scene) {
        changes++;
        if (!b.from) cuts++;
        began = i;
      }
      if (a.from && !b.from && b.scene === a.scene)
        lengths.push((i - began) / 60);
      // The hit throws an opening wide on its own picture.
      if (signals[i].drops > signals[i - 1].drops && a.from) {
        hits++;
        assert.ok(b.flew === 0 && !b.opens, `${name}: the hit at ${i / 60}`);
        assert.ok(log[i + 3].mix > a.mix + 0.02 || a.kind === TWIN, name);
      }
    }
  }
}
assert.ok(seen > 1000 && whole > 0.95 * 0.5 * seen, `${whole} of ${seen}`);
if (pictures) {
  lengths.sort((a, b) => a - b);
  const share = moving / pictures;
  console.log(
    `recorded sets: ${(share * 100).toFixed(1)}% of the time in a transition, ${lengths[0].toFixed(1)} to ${lengths.at(-1).toFixed(1)} s long, ${lengths[lengths.length >> 1].toFixed(1)} s in the middle; ${changes - cuts} of ${changes} changes are transitions, ${hits} thrown open by a drop; ${doubles / 20} doubles, ${kinds.size} kinds`,
  );
  assert.ok(share > 0.15 && share < 0.45, "share " + share);
  assert.equal(kinds.size, 10, "a kind nobody sees: " + [...kinds]);
  assert.equal(cuts, 0, cuts + " hard cuts");
}
console.log(
  `The logo travels: at most ${fastest[0].toFixed(3)} in place, ${(fastest[1] * 100).toFixed(1)}% in size and ${((fastest[2] * 180) / Math.PI).toFixed(1)} degrees a picture`,
);
