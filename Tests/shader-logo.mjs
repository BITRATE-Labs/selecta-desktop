// How the logo turns, and that the show changes scene with real transitions, on
// time. Over a made-up set, and over recorded ones where they are cut.
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { director, suits, TWIN } from "../src/shader/director.ts";
import { TURN, yawAt } from "../src/shader/logo.ts";
import { replay } from "../src/shader/replay.ts";
import { listener } from "../src/shader/signals.ts";
import { music } from "../src/stage-music.ts";

const ids = Object.keys(suits).sort();

/** One director over a list of signals, one a frame, and where the logo faces. */
function show(signals, seed, name) {
  const direct = director(seed);
  let was = 0;
  const poses = signals.map((s, i) => {
    const yaw = yawAt(s.turned);
    // Never backwards, never fast: a turn takes a quarter of a minute or more.
    const by = (yaw - was + 2 * Math.PI) % (2 * Math.PI);
    assert.ok(!i || by < 0.02, `${name} at ${i / 60}: it turns by ${by}`);
    was = yaw;
    return yaw;
  });
  return { log: signals.map((s) => direct(s, ids)), poses };
}

/** Music, a breakdown, a drop, and hits on every beat, at 174 BPM. */
function made() {
  const base = { ...listener().feed.signal };
  return Array.from({ length: 60 * 88 * 3 }, (_, i) => {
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
      ...{ dropAge: beat < 128 ? 999 : (beat - 128) % 256 },
      turned: (i / 60) * 1.2,
    };
  });
}
const set = made();
show(set, 0, "made up");

// --- The turn: a hold facing the room, then once round.
assert.equal(yawAt(0), 0);
assert.equal(yawAt(1.4), 0);
assert.ok(Math.abs(yawAt(TURN) - yawAt(0)) < 1e-9);
assert.ok(yawAt(TURN - 1e-6) > 6.28);
{
  // It has its back to the room for no more than a quarter of a turn or so.
  const back = Array.from({ length: 1000 }, (_, i) => yawAt((i * TURN) / 1000));
  assert.ok(back.filter((a) => Math.cos(a) < 0).length < 280);
}

// --- Volume sets its speed, with inertia, and only what was heard counts.
{
  /** Loud for four seconds, quiet for four, loud again, at any rate. */
  const run = (rate) => {
    const ears = listener(),
      on = { ...music, playing: true, decks: [], showBeat: 0, lead: -1 };
    const speeds = [];
    let turned = 0;
    for (let i = 0; i < 12 * rate; i++) {
      const t = (i * 1000) / rate,
        loud = i < 4 * rate || i >= 8 * rate ? -8 : -50;
      const n =
        Math.round(((i + 1) * 93.75) / rate) - Math.round((i * 93.75) / rate);
      ears.hear(
        {
          hops: Array.from({ length: n }, () => Array(8).fill(loud)),
          ...{ fine: Array(64).fill(-30), wave: Array(256).fill(0) },
        },
        t,
      );
      const { signal } = ears.frame(t, on);
      speeds.push((signal.turned - turned) * rate);
      turned = signal.turned;
    }
    return { speeds, turned, at: (s) => speeds[Math.round(s * rate)] };
  };
  const a = run(60),
    b = run(30);
  assert.ok(a.at(3.9) > a.at(7.9) * 1.8, `${a.at(3.9)} to ${a.at(7.9)}`);
  // Shortly after a change it is on its way, not there. It slows down slower.
  const part = (from, to, at) =>
    (a.at(at) - a.at(from)) / (a.at(to) - a.at(from));
  const down = part(3.9, 7.9, 4.45),
    up = part(7.9, 11.9, 8.45);
  assert.ok(down > 0.15 && down < 0.7, "slows down at once: " + down);
  assert.ok(up > down && up < 0.95, "speeds up at once: " + up);
  for (let i = 2; i < a.speeds.length; i++)
    assert.ok(Math.abs(a.speeds[i] - a.speeds[i - 1]) < 0.08, "jerks at " + i);
  assert.ok(Math.abs(a.turned - b.turned) < 0.25, `${a.turned} ${b.turned}`);
}
// --- Recorded sets: how much of the show is a real transition.
const folder = new URL("../work/slices/", import.meta.url);
let [pictures, moving, cuts, changes, hits, doubles] = [0, 0, 0, 0, 0, 0];
const kinds = new Set();
const lengths = [];
/** Pictures with none, one, two, three and four cells, and the fastest move. */
const counts = [0, 0, 0, 0, 0];
let most = 0;
for (const name of existsSync(folder) ? readdirSync(folder) : []) {
  const file = new URL(name + "/slice.json", folder);
  // Real mixing, and one long scripted set.
  if (!existsSync(file) || !/^(real-|s4$)/.test(name)) continue;
  const slice = JSON.parse(readFileSync(file, "utf8"));
  const listen = () => {
    Object.assign(music, { decks: [], lead: -1, showBeat: 0, playing: false });
    const sound = replay(slice);
    return (i) => {
      const { signal, cells } = sound.at((i * 1000) / 60);
      const { decks, at, inks, meet } = cells;
      const parts = decks.map((deck, n) => ({
        ...{ deck, size: at[n * 3 + 2], first: inks.slice(n * 6, n * 6 + 3) },
      }));
      return { ...signal, parts, low: meet[3] ? meet[1] : -1 };
    };
  };
  const hear = listen(),
    signals = Array.from({ length: Math.floor(slice.seconds * 60) }, (_, i) =>
      hear(i),
    );
  // Playing it again up to a moment, as after a seek, gives the same angle.
  const again = listen(),
    stop = signals.length >> 1;
  const upTo = Array.from({ length: stop }, (_, i) => again(i));
  assert.equal(
    show(upTo, 1, name).poses.at(-1),
    show(signals, 1, name).poses[stop - 1],
  );
  // Every track that is heard has a cell, in a colour of its own, and none is
  // there or gone from one picture to the next.
  signals.forEach(({ parts, low }, i) => {
    counts[parts.length]++;
    assert.ok(low < -0.55, name + ": they meet behind the logo");
    const pure = parts.map(({ first }) =>
      first.map((x) => x / Math.max(...first)),
    );
    pure.forEach((a, n) =>
      pure
        .slice(0, n)
        .forEach((b) =>
          assert.ok(
            Math.hypot(...a.map((x, k) => x - b[k])) > 0.5,
            `${name}: two cells alike at ${i / 60}`,
          ),
        ),
    );
    const was = signals[i - 1]?.parts ?? [];
    if (!was.length) return;
    const of = (list, deck) =>
      list.filter((c) => c.deck === deck).map((c) => c.size);
    for (const deck of [0, 1, 2, 3]) {
      const [a, b] = [of(was, deck), of(parts, deck)].map((x) =>
        x.reduce((p, q) => p + q, 0),
      );
      most = Math.max(most, Math.abs(a - b));
      assert.ok(
        Math.abs(a - b) < 0.1,
        `${name}: deck ${deck} from ${a} to ${b} at ${i / 60}`,
      );
    }
  });
  const twice = signals.flatMap((s, i) =>
    s.moment === "double" && i && s.moments > signals[i - 1].moments ? [i] : [],
  );
  for (const f of twice)
    assert.ok(signals[f].cells > 1, name + ": no cells at " + f / 60);
  for (let seed = 0; seed < 20; seed++) {
    const { log } = show(signals, seed, name);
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
if (pictures) {
  lengths.sort((a, b) => a - b);
  const share = moving / pictures;
  console.log(
    `recorded sets: ${(share * 100).toFixed(1)}% of the time in a transition, ${lengths[0].toFixed(1)} to ${lengths.at(-1).toFixed(1)} s long, ${lengths[lengths.length >> 1].toFixed(1)} s in the middle; ${changes - cuts} of ${changes} changes are transitions, ${hits} thrown open by a drop; ${doubles / 20} doubles, ${kinds.size} kinds`,
  );
  console.log(
    `one to four cells for ${counts
      .slice(1)
      .map((n) => (n / 60).toFixed(0))
      .join(
        ", ",
      )} s, none moves more than ${(100 * most).toFixed(1)}% of the picture at once`,
  );
  assert.ok(share > 0.12 && share < 0.45, "share " + share);
  assert.equal(kinds.size, 8, "a kind nobody sees: " + [...kinds]);
  assert.equal(cuts, 0, cuts + " hard cuts");
}
console.log("The logo: one place, slow turns, and changes with transitions");
