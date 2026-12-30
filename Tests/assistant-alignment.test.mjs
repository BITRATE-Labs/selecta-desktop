import assert from "node:assert/strict";
import { test } from "node:test";
import {
  anchor,
  late,
  match,
  meeting,
  nearest,
  step,
  timing,
} from "../src/assistant/alignment.ts";

const hz = 48000;
const beat = (bpm) => (60 * hz) / bpm;
// Positions are in beats from the grid. The phrase lines are 64 beats apart.
function music(side, at, extra = {}) {
  const { bpm = 174, tempo = bpm, id = "track-" + side, grid = 900 } = extra;
  const frame = (n) => grid + n * beat(bpm);
  return {
    side,
    tempo,
    deck: {
      id,
      pos: frame(at),
      length: 48000 * 300,
      marks: { bpm, grid, cue: 0, drop: frame(extra.drop ?? 192) },
    },
    song: extra.song ?? {
      id,
      primary_drop: frame(extra.drop ?? 192),
      phrases: (extra.lines ?? [0, 64, 128, 192, 256]).map((n) => ({
        at: frame(n),
        kind: n === (extra.drop ?? 192) ? "drop" : "phrase",
      })),
    },
  };
}
const near = (a, b, message) =>
  assert.ok(Math.abs(a - b) < 1e-6, `${message ?? ""} ${a} != ${b}`);
const moved = (target, at) => ({
  ...target,
  deck: { ...target.deck, pos: at },
});

test("beat and phrase alignment are separate, and late is positive", () => {
  const a = music(0, 100);
  for (const [at, inBeat, inPhrase] of [
    [100, 0, 0],
    [99, 0, 1],
    [101.25, -0.25, -1.25],
    [36, 0, 0],
    [84, 0, 16],
  ]) {
    near(late(a, music(1, at), "beat"), inBeat, "beat at " + at);
    near(late(a, music(1, at), "phrase"), inPhrase, "phrase at " + at);
  }
});

test("a whole phrase apart is on phrase, and only the drops show it", () => {
  const now = timing(music(0, 100), music(1, 36));
  assert.equal(now.beatsLateWithinPhrase, 0);
  assert.equal(now.dropBeatsLate, 64);
  assert.equal(now.sameTrackBeatsLate, undefined);
});

test("the nearest line wins, stays on the tape and leaves nothing over", () => {
  for (const [from, at, unit] of [
    [100, 99, "phrase"],
    [100, 101.3, "phrase"],
    [100, 80, "phrase"],
    [103, 77.6, "bar"],
    [100, 40.4, "beat"],
    [60, 3, "phrase"],
  ]) {
    const a = music(0, from),
      b = music(1, at);
    const to = nearest(a, b, unit);
    assert.ok(to >= 0 && to < b.deck.length);
    near(late(a, moved(b, to), unit), 0, [from, at, unit].join());
  }
  // Two beats early near the very start has to go a phrase ahead.
  const b = music(1, 0.5, { grid: 0 });
  const to = nearest(music(0, 62.5), b, "phrase");
  near(to / beat(174), 62.5);
});

test("a shorter section starts its own phrase", () => {
  const a = music(0, 100, { lines: [0, 64, 96, 160], drop: 160 });
  near(late(a, music(1, 68), "phrase"), 0);
  near(late(a, music(1, 70), "phrase"), -2);
});

test("87 under 174 BPM meets on every beat of the faster deck", () => {
  const slow = music(1, 50, { bpm: 87 }),
    fast = music(0, 100);
  near(step(fast, slow), beat(174));
  near(step(slow, fast), beat(174));
  near(late(fast, slow, "beat"), 0);
  near(late(fast, music(1, 50.25, { bpm: 87 }), "beat"), 0.5);
  assert.equal(timing(fast, slow).tempoMatched, true);
  assert.equal(timing(fast, music(1, 50, { bpm: 172 })).tempoMatched, false);
});

test("a double matches position, other tracks match their primary drops", () => {
  const a = music(0, 100, { id: "same" });
  const b = music(1, 98.4, { id: "same" });
  assert.equal(match(a, b), a.deck.pos);
  near(timing(a, b).sameTrackBeatsLate, 1.6);
  const c = music(1, 40, { bpm: 170, tempo: 174, drop: 128 });
  const to = match(music(0, 100), c);
  near((to - c.deck.marks.grid) / beat(170), 128 - 92);
  assert.equal(
    match(a, {
      ...c,
      song: undefined,
      deck: { ...c.deck, marks: { bpm: 170 } },
    }),
    undefined,
  );
});

test("a chosen pair of points allows for the speed of each deck", () => {
  const a = music(0, 0, { bpm: 170, tempo: 176, grid: 0 });
  const b = music(1, 0, { bpm: 174, tempo: 176, grid: 0 });
  const at = meeting(a, b, 16 * beat(170), 20 * beat(174));
  near(at / beat(174), 4);
});

test("the decks that agree are the reference, then the tempo master", () => {
  const rows = [music(0, 100), music(1, 36), music(2, 99)];
  assert.equal(anchor(rows, 2).side, 0);
  assert.equal(anchor(rows, 1).side, 1);
  assert.equal(anchor([rows[0], rows[2]], 2).side, 2);
  assert.equal(anchor([rows[0], rows[2]], null).side, 0);
  assert.equal(anchor([], 0), undefined);
});
