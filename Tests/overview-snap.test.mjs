import assert from "node:assert/strict";
import test from "node:test";
import { SnapGuide } from "../src/snap-guide.ts";
import { overviewSnap } from "../src/snap-overview.ts";

const hz = 48000;
const deck = (i, seconds, playing = i === 0, bpm = 120) => ({
  id: "track" + i,
  rev: 1,
  marks: { grid: 0, cue: 0, bpm },
  pos: seconds * hz,
  length: 240 * hz,
  starts: 1,
  fader: 1,
  pitch: 0,
  playing,
  has_grid: true,
  sync: false,
  leader: i,
});
const pair = () => [deck(0, 10.25), deck(1, 150)];
const near = (decks, at, width = 960, marks = [], checking) =>
  overviewSnap(decks, 0, 1, (i) => marks[i] ?? [], hz, {
    at: at * hz,
    width,
    checking,
  });

test("the eight-pixel overview window follows the reference phase through gaps in the cue map", () => {
  const decks = pair();
  decks[1].marks.grid = 0.125 * hz;
  const pick = near(decks, 76.375);
  assert.equal(pick.destination, 74.375 * hz);
  assert.equal(pick.targetAt - (pick.at - decks[0].pos), pick.destination);
  assert.equal(near(decks, 76.376), undefined);
  assert.equal(near(decks, 76.375, 1920), undefined);
  assert.equal(near(decks, 76.375, 480).destination, pick.destination);
  decks[0].pos += 0.75 * hz;
  assert.equal(near(decks, 76.375).destination, 75.125 * hz);
  // Half phrases are useful when there is room to leave free seeks between them.
  assert.equal(near(decks, 91).destination, 91.125 * hz);
  assert.equal(near(decks, 91, 200), undefined);
});

test("a saved cue pair can reach before the current playhead and wins over the plain grid", () => {
  const decks = pair();
  const p = (at) => ({ at: at * hz, key: "manual", label: "entry" });
  const pick = near(decks, 74.25, 960, [[p(23)], [p(88)]]);
  assert.equal(pick.side, 0);
  assert.equal(pick.at, 23 * hz);
  assert.equal(pick.targetAt, 88 * hz);
  assert.equal(pick.destination, 75.25 * hz);
  assert.ok(pick.targetAt < decks[1].pos);
});

test("a direct hit keeps the button landing even when the cursor is just beyond its cue", () => {
  const decks = [deck(0, 10.25), deck(1, 0)];
  const guide = new SnapGuide(hz);
  const tracks = [10.35, 50.35].map((t) => ({
    mine: { cues: [{ at: t * hz, key: "manual" }] },
  }));
  guide.update({ decks, tempo_master: 0 }, tracks, new Map());
  guide.advance(undefined, 0);
  assert.equal(guide.destination(1), 50.25 * hz);
  assert.equal(guide.near(1, 50.4 * hz, 960).destination, guide.destination(1));
  assert.equal(guide.near(1, 50.4 * hz, 960, [true, false]), undefined);
});

test("local phrase markers still set phase after the last explicit cue", () => {
  const decks = pair();
  const phrase = (at) => ({ at: at * hz, role: "phrase" });
  const pick = near(decks, 77, 960, [
    [phrase(4), { at: 9 * hz, role: "hype" }],
    [phrase(7), { at: 70 * hz, role: "bass" }],
  ]);
  assert.equal(pick.destination, 77.25 * hz);
});

test("the projected guide uses both transport speeds including half-time sync", () => {
  const decks = [deck(0, 10, true, 180), deck(1, 100, false, 90)];
  Object.assign(decks[1], { leader: 0, sync: true, doubling: -1 });
  const pick = near(decks, 74.5);
  assert.equal(pick.destination, 74 * hz);
  decks[0].pitch = 20;
  const guide = new SnapGuide(hz);
  guide.update({ decks, tempo_master: 0 }, [], new Map());
  guide.advance(undefined, 0);
  assert.equal(guide.near(1, 74 * hz, 960).destination, pick.destination);
  guide.advance(
    {
      decks: [
        { ...decks[0], speed: 1.2, remaining: 0 },
        { ...decks[1], speed: 0 },
      ],
      when: 0,
    },
    100,
  );
  assert.equal(
    guide.near(1, 74 * hz, 960).destination,
    pick.destination + 5760,
  );
});

test("only a valid, distinct rolling deck can supply a landing", () => {
  for (const side of [0, 1]) {
    for (const change of [
      { holding: true },
      { loop_in: 1, loop_out: 5 },
      { jog: { touch: true } },
      { jog: { reverse: true } },
      { jog: { frames: 3 } },
      { has_grid: false },
      { no_tempo: true },
      { length: 0 },
      { pitch: -100 },
      { marks: { bpm: 0, grid: 0 } },
    ]) {
      const decks = pair();
      Object.assign(decks[side], change);
      assert.equal(
        near(decks, 74.25),
        undefined,
        JSON.stringify({ side, change }),
      );
    }
    const checking = [side === 0, side === 1];
    assert.equal(near(pair(), 74.25, 960, [], checking), undefined);
  }
  const decks = pair();
  decks[0].playing = false;
  decks[1].playing = true;
  assert.equal(near(decks, 74.25), undefined);
  assert.equal(near(pair(), -1), undefined);
  assert.equal(near(pair(), 240), undefined);
  assert.equal(near(pair(), 74.25, 0), undefined);
});

test("unrelated clocks and ambiguous moving masters cannot supply a second phase", () => {
  const decks = pair();
  decks.push(deck(2, 12.5, true, 150));
  assert.equal(near(decks, 76.5), undefined);
  decks[1].playing = true;
  assert.equal(
    overviewSnap(decks, 0, 0, () => [], hz, { at: 74 * hz, width: 960 }),
    undefined,
  );
});
