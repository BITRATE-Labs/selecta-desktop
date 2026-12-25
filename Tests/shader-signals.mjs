// The shader signal layer against a made-up drum & bass loop with known hits:
// eight bars without bass, then eight with everything. Recorded sets are not
// in the repository. When cut slices are here (Scripts/shader-slices.mjs) the
// detector is also marked against the drum stems of real music.
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { landingsOf, listener } from "../src/shader/signals.ts";
import { analyse, music } from "../src/stage-music.ts";
import { replay } from "../src/shader/replay.ts";

const rate = 48000,
  bpm = 174,
  beat = (rate * 60) / bpm,
  bars = 16;
let seed = 7;
const noise = () => {
  seed = (seed * 48271) % 2147483647;
  return (seed / 2147483647) * 2 - 1;
};
// Hats have no low end: difference the noise twice.
let [n1, n2] = [0, 0];
const hiss = () => {
  const x = noise(),
    y = (x - 2 * n1 + n2) / 3;
  [n2, n1] = [n1, x];
  return y;
};
const audio = new Float32Array(Math.ceil(bars * 4 * beat));
const hits = [];
const add = (at, seconds, f) => {
  const from = Math.round(at);
  for (let i = 0; i < seconds * rate && from + i < audio.length; i++)
    audio[from + i] += f(i / rate);
};
const tau = 2 * Math.PI;
// A pad holds all the way through.
add(0, audio.length / rate, (t) => 0.05 * Math.sin(tau * 440 * t));
for (let b = 0; b < bars * 4; b++) {
  const full = b >= 32;
  for (const half of [0, 0.5])
    add((b + half) * beat, 0.05, (t) => 0.2 * hiss() * Math.exp(-t * 80));
  if (!full) continue;
  add(
    b * beat,
    beat / rate,
    (t) => 0.5 * Math.sin(tau * (b % 8 < 4 ? 49 : 55) * t),
  );
  if (b % 2) {
    hits.push({ at: b * beat, snare: true });
    add(
      b * beat,
      0.16,
      (t) =>
        (0.45 * Math.sin(tau * 200 * t) + 0.5 * noise()) * Math.exp(-t * 24),
    );
  }
  if (b % 4 === 0 || b % 4 === 2) {
    const at = (b + (b % 4 ? 0.5 : 0)) * beat;
    hits.push({ at, snare: false });
    add(
      at,
      0.18,
      (t) =>
        0.6 *
          Math.sin(tau * (55 * t + 6 * (1 - Math.exp(-t * 40)))) *
          Math.exp(-t * 14) +
        0.3 * noise() * Math.exp(-t * 300),
    );
  }
}

// The app's rows (engine spectrum::listen), by a plain transform.
const edges = [0, 2, 5, 12, 32, 64, 128, 213, 341].map((e) => e + 1);
const turn = Array.from({ length: 1024 }, (_, i) => [
  Math.cos((tau * i) / 1024),
  Math.sin((tau * i) / 1024),
]);
function hopRow(end, gain) {
  const x = Float32Array.from({ length: 1024 }, (_, i) =>
    end - 1024 + i < 0
      ? 0
      : gain * audio[end - 1024 + i] * (0.5 - 0.5 * turn[i][0]),
  );
  return edges.slice(0, 8).map((from, b) => {
    let power = 0;
    // Every fourth bin of the wide bands is plenty for noise.
    const stride = from > 30 ? 4 : 1;
    for (let k = from; k < edges[b + 1]; k += stride) {
      let re = 0,
        im = 0;
      for (let i = 0; i < 1024; i++) {
        const w = turn[(k * i) & 1023];
        re += x[i] * w[0];
        im += x[i] * w[1];
      }
      power += (re * re + im * im) * stride * 4;
    }
    return 10 * Math.log10(Math.max(1e-12, power / (0.75 * 1024 * 1024)));
  });
}
const rows = [];
for (let end = 512; end <= audio.length; end += 512) rows.push(hopRow(end, 1));

function play(gain) {
  const ears = listener();
  const shift = 20 * Math.log10(gain);
  const events = [];
  const at = {};
  let next = 0,
    last = { kicks: 0, snares: 0, drops: 0 };
  for (let f = 0; f * 800 < audio.length; f++) {
    const frame = f * 800,
      t = (f * 1000) / 60;
    // A packet every 33 ms carries what was heard since the last.
    if (f % 2 === 0) {
      const hops = [];
      while ((next + 1) * 512 <= frame)
        hops.push(rows[next++].map((v) => Math.max(-120, v + shift)));
      ears.hear(
        { hops, fine: Array(64).fill(-30), wave: Array(256).fill(0) },
        t,
      );
    }
    analyse(music, {
      ...{ t, count: 1, master: gain, cross: 0.5 },
      spectrum: Array(30).fill(-20),
      view: () => ({
        ...{ id: "a" + gain, rev: 1, bpm, beat, level: 0.7, playing: true },
        ...{ length: audio.length, pos: frame, grid: 0, drop: 0, heard: true },
        ...{ barOffset: 0, phraseOffset: 0, loop_in: 0, loop_out: 0 },
      }),
    });
    const { signal: s } = ears.frame(t, music);
    if (s.kicks > last.kicks) events.push({ at: frame, snare: false });
    if (s.snares > last.snares) events.push({ at: frame, snare: true });
    if (s.drops > last.drops) (at.drops ??= []).push(frame / beat);
    if (Math.floor(frame / beat) === 30) at.before ??= { ...s };
    if (Math.floor(frame / beat) === 34) at.after ??= { ...s };
    last = { ...s };
  }
  return { events, ...at };
}
for (const gain of [1, 0.1]) {
  const { events, before, after, drops } = play(gain);
  const used = new Set();
  let named = 0;
  for (const hit of hits) {
    const i = events.findIndex(
      (e, k) =>
        !used.has(k) && e.at > hit.at - 500 && e.at - hit.at < 0.09 * rate,
    );
    if (i < 0) continue;
    used.add(i);
    named += events[i].snare === hit.snare;
  }
  const label = `gain ${gain}: found ${used.size} of ${hits.length}, ${events.length} fired`;
  assert.ok(used.size >= hits.length * 0.85, label);
  assert.ok(events.length <= hits.length * 1.35, label);
  assert.ok(named >= used.size * 0.9, `${label}, ${named} named right`);
  assert.ok(before.calm > 0.8 || gain < 1, "a breakdown is calm");
  assert.ok(after.calm < 0.2 && after.bass > 0.5, "the bass is back");
  assert.equal(drops?.length, 1, "one drop");
  assert.ok(Math.abs(drops[0] - 32) < 1, "on its beat: " + drops[0]);
  assert.ok(after.drop > 0.5);
}

// A mix that is turned down, or one loud pop, must not read as a breakdown.
// Sixteen bars of the full part, over and over, with a waveform that is loud.
const loop = rows.slice(
  Math.ceil((36 * beat) / 512),
  Math.ceil((64 * beat) / 512),
);
const loud = new Uint8Array(256 * 4).fill(200);
function listen(seconds, change, { playing = true, row } = {}) {
  const ears = listener(),
    log = [];
  let next = 0;
  for (let f = 0; f < seconds * 60; f++) {
    const t = (f * 1000) / 60 + 1e6;
    if (f % 2 === 0) {
      const hops = [];
      for (; next * 512 <= f * 800; next++)
        hops.push(
          (row ?? loop[next % loop.length]).map(
            (v) => v + change((next * 512) / rate),
          ),
        );
      ears.hear(
        { hops, fine: Array(64).fill(-30), wave: Array(256).fill(0) },
        t,
      );
    }
    analyse(music, {
      ...{ t, count: 1, master: playing ? 1 : 0, cross: 0.5 },
      spectrum: Array(30).fill(playing ? -20 : -120),
      view: () => ({
        ...{ id: "loud", rev: 1, bpm, beat, level: 0.7, playing },
        ...{ length: rate * 200, pos: f * 800, grid: 0, drop: 0, heard: true },
        ...{ barOffset: 0, phraseOffset: 0, loop_in: 0, loop_out: 0 },
        bins: loud,
      }),
    });
    log.push({ ...ears.frame(t, music).signal });
  }
  return log;
}
for (const [name, change] of [
  ["9 dB down", (t) => (t > 20 ? -9 : 0)],
  ["a pop", (t) => (t > 20 && t < 20.15 ? 18 : 0)],
]) {
  const log = listen(40, change);
  const at = (t) => log[t * 60 - 1];
  assert.ok(at(30).calm < 0.2, `${name}: not a breakdown, ${at(30).calm}`);
  const before = at(18).kicks + at(18).snares - at(10).kicks - at(10).snares,
    after = at(39).kicks + at(39).snares - at(31).kicks - at(31).snares;
  assert.ok(after > before * 0.7, `${name}: ${before} hits became ${after}`);
}
// Hiss between two tracks is not a drummer.
{
  const log = listen(30, () => 0, {
    playing: false,
    get row() {
      return Array.from({ length: 8 }, () => -90 + 4 * noise());
    },
  });
  assert.equal(log.at(-1).kicks + log.at(-1).snares, 0);
}

// The waveform tells where the bass will come back.
const bins = new Uint8Array(64 * 8 * 4);
for (let i = 0; i < 64 * 8; i++)
  bins[i * 4 + 1] = i < 16 * 8 ? 200 : i < 32 * 8 ? 20 : 220;
assert.deepEqual(landingsOf(bins, 8, 0), [32]);
// The count to it survives a pickup kick in the last bar, and the drop lands on
// the beat, not on the kick.
{
  const ears = listener();
  let due = [],
    landed;
  for (let f = 0; f < 60 * 14; f++) {
    const pos = f * 800,
      at = pos / beat,
      t = (f * 1000) / 60 + 2e6;
    const full = at < 16 || at >= 32 || (at > 29.5 && at < 30.3);
    ears.hear(
      {
        hops: [
          Array(8).fill(full ? -20 : -50),
          Array(8).fill(full ? -21 : -50),
        ],
        ...{ fine: Array(64).fill(-30), wave: Array(256).fill(0) },
      },
      t,
    );
    analyse(music, {
      ...{ t, count: 1, master: 1, cross: 0.5 },
      spectrum: Array(30).fill(-20),
      view: () => ({
        ...{ id: "due", rev: 1, bpm, beat, level: 0.7, playing: true },
        ...{ length: beat * 64, pos, grid: 0, drop: 0, heard: true },
        ...{ barOffset: 0, phraseOffset: 0, loop_in: 0, loop_out: 0 },
        bins,
      }),
    });
    const { signal: s } = ears.frame(t, music);
    if (at > 25 && at < 31.8) due.push(Math.abs(s.due - (32 - at)));
    if (s.drops && landed === undefined && at > 20) landed = at;
  }
  assert.ok(Math.max(...due) < 0.1, "the count to the drop holds");
  assert.ok(landed >= 31.8 && landed < 32.3, "it landed at " + landed);
}

const folder = new URL("../work/slices/", import.meta.url);
let [good, fired, real] = [0, 0, 0];
for (const name of existsSync(folder) ? readdirSync(folder) : []) {
  const file = new URL(name + "/slice.json", folder);
  if (!existsSync(file)) continue;
  const slice = JSON.parse(readFileSync(file, "utf8"));
  if (slice.truth.covered < 0.85) continue;
  const sound = replay(slice);
  const events = [];
  let count = 0;
  for (let f = 0; f < slice.seconds * 60; f++) {
    const { signal: s } = sound.at((f * 1000) / 60);
    if (s.kicks + s.snares > count) events.push((f * 1000) / 60);
    count = s.kicks + s.snares;
  }
  const truth = [...slice.truth.kick, ...slice.truth.snare];
  const used = new Set();
  for (const t of truth) {
    const i = events.findIndex(
      (e, k) => !used.has(k) && e >= t - 20 && e <= t + 90,
    );
    if (i >= 0) used.add(i);
  }
  good += used.size;
  fired += events.length;
  real += truth.length;
}
if (real) {
  const f1 = (2 * good) / (fired + real);
  console.log(
    `real drums: ${good} of ${real} found, ${fired} fired, F1 ${f1.toFixed(2)}`,
  );
  assert.ok(f1 > 0.8);
}
