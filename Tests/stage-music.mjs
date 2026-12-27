// Run directly with Node 24. Only the public analysis inputs are simulated.
import assert from "node:assert/strict";
import { logoPulse, bars } from "../src/logo-bars.ts";
import { analyse, music } from "../src/stage-music.ts";
let tick = 0;
const beat = (48000 * 60) / 174;
const deck = (id, beats, level = 0.7) => ({
  id,
  bpm: 174,
  level,
  beat,
  playing: true,
  length: 512 * beat,
  pos: beats * beat,
  grid: 0,
  loop_in: 0,
  loop_out: 0,
  heard: true,
  drop: 32 * beat,
});
function step(ds, master = 0.7, spectrum) {
  analyse(music, {
    t: (tick++ * 1000) / 29,
    count: ds.length,
    view: (i) => ds[i],
    master,
    cross: 0.5,
    spectrum,
  });
}
for (let i = 0; i < 20; i++)
  step([deck("a", i / 10), deck("b", 240 + i / 10, 0)]);
assert.ok(
  Math.abs(music.showBeat - 1.9) < 0.001,
  "visual clock follows playback",
);
let prev = music.showBeat;
for (let i = 20; i < 42; i++) {
  step([deck("a", i / 10, 0), deck("b", 240 + i / 10)]);
  assert.ok(
    Math.abs(music.showBeat - prev - 0.1) < 0.001,
    "handoff preserves continuity",
  );
  prev = music.showBeat;
}
assert.equal(music.lead, 1);
for (let i = 0; i < 12; i++) step([deck("b", 60 + i / 10)], 0);
assert.equal(music.playing, false);
assert.equal(music.showBeat, prev, "muted master freezes clock");
for (let i = 0; i < 18; i++) step([deck("c", 29.99 + i / 10)]);
step([deck("c", 50)]);
assert.equal(music.release, 0, "a seek across a marker is not a drop");
for (let i = 0; i < 23; i++) step([deck("d", 29.95 + i / 10)]);
assert.ok(music.release > 0.9, "a played crossing releases");
step([deck("e", 30)]);
assert.equal(music.release, 0, "a new track must not inherit a release");
for (let i = 0; i < 50; i++)
  step(
    [deck("e", 32 + i / 10)],
    0.8,
    Array.from({ length: 30 }, (_, k) => (k === 4 ? -8 : -120)),
  );
assert.ok(
  music.bass > 0.65 && music.high < 0.1,
  "measured bass drives the field without waveform bins",
);
for (let i = 0; i < 40; i++)
  step(
    [deck("e", 37 + i / 10)],
    0.8,
    Array.from({ length: 30 }, (_, k) => (k === 25 ? -8 : -120)),
  );
assert.ok(
  music.high > 0.65 && music.bass < 0.1,
  "EQ cuts stop driving the field",
);

// Phrases that start 16 beats off the grid, the second one a half phrase.
const lined = { lines: [16, 80, 112].map((n) => n * beat) };
for (const [at, phrase, p64] of [
  [100, 1, 20],
  [120, 2, 8],
  [190, 2, 63.99],
]) {
  step([{ ...deck("lines", at), ...lined }]);
  assert.equal(music.decks[0].phrase, phrase);
  assert.ok(Math.abs(music.decks[0].p64 - p64) < 1e-6);
}
step([deck("grid", 100)]);
assert.deepEqual([music.decks[0].phrase, music.decks[0].p64], [1, 36]);

const loop = (beats) => ({
  ...deck("loop", beats),
  loop_in: 8 * beat,
  loop_out: 12 * beat,
});
step([loop(11.95)]);
prev = music.showBeat;
step([loop(8.05)]);
assert.ok(
  Math.abs(music.showBeat - prev - 0.1) < 1e-6,
  "unwrap an audible loop",
);
prev = music.showBeat;
step([loop(8.05)]);
assert.equal(music.showBeat, prev, "no clock drift while a loop is stalled");
const marked = (b, drop = 10) => ({ ...loop(b), drop: drop * beat });
for (let i = 0; i < 12; i++) step([marked(8.95 + i / 10)]);
assert.ok(music.release > 0.98, "play through a marker inside a loop");
step([marked(10.15)]);
assert.ok(music.release > 0.97, "release continues after the countdown wraps");
for (let i = 0; i < 20; i++) step([marked(10.05 + i / 10, 8)]);
step([marked(8.05, 8)]);
assert.ok(music.release > 0.97, "loop start can itself be the drop");
prev = music.showBeat;
step([{ ...marked(8.15, 8), playing: false }]);
assert.equal(music.release, 0, "pause clears the release");
assert.equal(music.showBeat, prev);
const loudBins = new Uint8Array(100).fill(255);
for (let i = 0; i < 60; i++)
  step(
    [{ ...deck("silence", i / 10), bins: loudBins }],
    0.7,
    new Array(30).fill(-120),
  );
assert.equal(
  music.playing,
  false,
  "a silent tap takes precedence over populated bins",
);
assert.ok(music.energy < 0.01);
for (let i = 0; i < 12; i++)
  step([{ ...deck("silence", 6 + i / 10), bins: loudBins }]);
assert.ok(
  music.playing && music.energy > 0.6,
  "an absent spectrum falls back to wave bins",
);
console.log(
  "Stage music follows the master, handoffs, silence and genuine drops.",
);

// Observed with a B2B clock: an empty peak report between valid spectra.
const bands = new Array(30).fill(-24);
for (let i = 0; i < 120; i++) {
  step([deck("live", 20 + i / 10)], i % 10 === 5 ? 0 : 0.8, bands);
  assert.equal(music.playing, true, "a missing peak must not dim the laptop");
}
for (let i = 0; i < 12; i++) step([deck("live", 32 + i / 10)], 0, bands);
assert.equal(
  music.playing,
  false,
  "stale spectrum cannot keep a muted bus live",
);
step([deck("live", 34)], 1, bands);
step([deck("live", 34.1)], 0, new Array(30).fill(-120));
assert.equal(music.playing, false, "confirmed silence wins immediately");

// Compare both marks on the same loud, steady mix, then let the springs settle.
for (const fps of [30, 60, 120]) {
  const simulate = (surface) => {
    const pulse = logoPulse(surface);
    const heights = bars.map(() => []);
    let glow = 0;
    for (let i = 0; i < fps * 5; i++) {
      const t = (i * 1000) / fps;
      const kick = Math.exp(-5 * (((t * 174) / 60000) % 1));
      const frame = pulse(t, 0.55 + 0.25 * kick, 0.45 + 0.45 * kick, kick);
      frame.forEach((bar, j) => {
        assert.equal(bar.y + bar.height / 2, 12);
        assert.equal(bar.x, bars[j][0]);
        assert.ok(
          bar.height >= 8 && bar.height <= (surface === "stage" ? 40 : 34),
        );
        if (i > fps * 2) heights[j].push(bar.height);
      });
      if (i > fps * 2) glow = Math.max(glow, frame[0].glow);
    }
    for (let i = 0; i < fps * 2; i++) pulse(5000 + (i * 1000) / fps, 0, 0);
    pulse(7000, 0, 0).forEach((bar, j) => {
      assert.ok(Math.abs(bar.height - bars[j][1]) < 0.001 && bar.glow < 0.001);
    });
    return { range: heights.map((h) => Math.max(...h) - Math.min(...h)), glow };
  };
  const title = simulate("header"),
    badge = simulate("stage");
  assert.ok(title.glow < 0.63 && badge.glow > 0.4);
  title.range.forEach((v, i) => assert.ok(v > 0 && badge.range[i] > 2 * v));
}
console.log("Logo motion and settling passed at 30, 60 and 120 fps");
