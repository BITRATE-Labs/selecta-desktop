import { test } from "node:test";
import assert from "node:assert/strict";
import { SnapGuide } from "../src/snap-guide.ts";
import { callAt, callPositions } from "../src/call-positions.ts";
import { buttonSnap, landmarks, effectiveBpm } from "../src/smart-snap.ts";

const hz = 48000;
const deck = (side, playing, at = 0, bpm = 120) => ({
  id: "track" + side,
  length: hz * 240,
  rev: 1,
  marks: { cue: 0, bpm, grid: 0 },
  starts: +playing,
  pitch: 0,
  pos: at * hz,
  fader: 1,
  playing,
  leader: side,
  sync: false,
  has_grid: true,
});
const cues = (...seconds) => ({
  mine: {
    cues: seconds.map((t, i) => ({ at: t * hz, key: "cue" + i, slot: i })),
  },
});
const tags = new Map();
function results() {
  let runs = 0;
  const guide = new SnapGuide(hz, (...args) => {
    runs++;
    return buttonSnap(...args);
  });
  return { guide, runs: () => runs };
}

test("the saved start stays a stop after a memory cue is called", () => {
  const d = deck(0, false, 30);
  d.marks.cue = 30 * hz;
  const stops = callPositions(d, { marks: { cue: 2 * hz } }, {}, hz);
  assert.deepEqual(stops.markers, [2 * hz, 30 * hz]);
});

test("CALL stops survive a measure crossing and change only on edits or a mode change", () => {
  const { guide } = results();
  const lead = deck(0, true, 31);
  lead.marks.cue = 32 * hz;
  lead.marks.drop = 34.125 * hz;
  const board = { decks: [lead, deck(1, false)], tempo_master: 0 };
  const update = (prefs = {}) => {
    guide.update(globalThis.structuredClone(board), [], tags, prefs);
    guide.advance(undefined, 0);
    return guide.calls(0);
  };
  const stops = update();
  const copy = globalThis.structuredClone(stops);
  assert.equal(callAt(copy, 31 * hz, true), 32 * hz);
  lead.pos = 33 * hz;
  assert.equal(update(), stops);
  assert.equal(callAt(copy, lead.pos, false), 32 * hz);
  assert.equal(callAt(copy, lead.pos, true), 34.125 * hz);
  lead.marks.drop = 36 * hz;
  assert.equal(callAt(update(), lead.pos, true), 36 * hz);
  assert.equal(
    callAt(update({ stop_memory: false }), lead.pos, true),
    undefined,
  );
  const moving = update({ phrase_call: true });
  assert.equal(callAt(moving, lead.pos, true), 65 * hz);
  assert.equal(callAt(moving, lead.pos, false), hz);
  assert.equal(callAt(moving, lead.length - 2 * hz, true), undefined);
  lead.playing = false;
  assert.equal(callAt(update({ phrase_call: true }), lead.pos, true), 36 * hz);
});

test("a scrolling target follows transport packets without looking up cue pairs each time", () => {
  const { guide, runs } = results();
  const decks = [deck(0, true), deck(1, false)];
  const board = { decks, tempo_master: 0 },
    tracks = [cues(45), cues(54)];
  for (let i = 0; i < 480; i++) {
    if (!(i % 6)) guide.update(globalThis.structuredClone(board), tracks, tags);
    guide.advance(
      {
        decks: [
          { ...decks[0], pos: i * 800, speed: 1 },
          { ...decks[1], speed: 0 },
        ],
        when: 0,
      },
      0,
    );
    assert.equal(guide.destination(1), hz * 9 + i * 800);
    assert.equal(guide.destination(1), hz * 9 + i * 800);
  }
  assert.equal(runs(), 1);
});

test("a seek, clock change, cue edit, loop, and replacement invalidate a guide", () => {
  const { guide } = results();
  const decks = [deck(0, true), deck(1, false)];
  const board = { decks, tempo_master: 0 },
    tracks = [cues(15), cues(23)];
  const get = () => {
    guide.update(board, tracks, tags);
    guide.advance(undefined, 0);
    return guide.destination(1);
  };
  assert.equal(get(), 8 * hz);
  decks[0].pos = 16 * hz;
  assert.equal(get(), undefined);
  decks[0].pos = 9 * hz;
  assert.equal(get(), 17 * hz);
  decks[1].pitch = 25;
  assert.equal(get(), 15.5 * hz);
  tracks[1] = cues(33);
  assert.equal(get(), 25.5 * hz);
  decks[1].loop_in = hz;
  decks[1].loop_out = 2 * hz;
  assert.equal(get(), undefined);
  decks[1] = deck(2, false, 0, 90);
  tracks[1] = cues(18);
  assert.equal(get(), 12 * hz);
  board.tempo_master = 1;
  decks[0].playing = false;
  assert.equal(get(), undefined);
});

function compare(board, tracks, ticks) {
  const { guide, runs } = results();
  const { decks, tempo_master } = board;
  const points = decks.map((d, i) => landmarks(d, tracks[i], true));
  const side = decks.length - 1;
  const speed = decks.map((d, i) => effectiveBpm(decks, i) / d.marks.bpm);
  for (let n = 0; n < ticks; n++) {
    guide.update(board, tracks, tags);
    guide.advance(undefined, 0);
    const direct = buttonSnap(decks, tempo_master, side, (i) => points[i], hz);
    const value = guide.destination(side);
    const error = Math.abs(value - direct?.destination);
    if (!((value == null && !direct) || error < 1e-5))
      assert.fail(
        JSON.stringify({
          n,
          value,
          direct,
          times: decks.map((d) => d.pos / hz),
          runs: runs(),
        }),
      );
    for (const [i, d] of decks.entries())
      if (d.playing) d.pos += speed[i] * 797;
  }
  return runs();
}

test("the line and button agree across reach, rush, score and half-time changes", () => {
  for (const rolling of [true, false]) {
    for (const sync of [true, false]) {
      const d = deck(2, rolling, 2.75, 87);
      if (sync) Object.assign(d, { sync: true, leader: 0, doubling: -1 });
      const decks = [deck(0, true, 2, 174), deck(1, true, 2, 174), d];
      const tracks = [
        cues(6, 9, 12, 13, 16, 48),
        cues(5, 12, 15, 25, 40),
        cues(4, 5.5, 9.2, 14.3, 28, 43, 51),
      ];
      assert.ok(compare({ decks, tempo_master: 0 }, tracks, 1900) < 300);
    }
  }
});
test("a later cue becomes reachable and then expires even if there was no initial match", () => {
  const decks = [deck(0, true), deck(1, false)];
  assert.ok(
    compare({ decks, tempo_master: 0 }, [cues(12), cues(5)], 1300) < 10,
  );
});

test("the only deck on Master is never offered a deck that nobody hears", () => {
  const { guide } = results();
  const open = { trim: 1, assign: 0 };
  const decks = [
    { ...deck(0, true, 10.25), ...open },
    { ...deck(1, true, 30.25), ...open, fader: 0 },
  ];
  const board = { decks, tempo_master: 0, cross: 0, master: 1 };
  const tracks = [cues(45, 77), cues(54, 86)];
  const offers = (i) => {
    guide.update(globalThis.structuredClone(board), tracks, tags);
    guide.advance(undefined, 0);
    const previews = [];
    const pick = guide.near(i, 80 * hz, 960, undefined, previews);
    return [previews.length > 0 || !!pick, guide.destination(i) != null];
  };
  assert.deepEqual(offers(0), [false, false]);
  // The unheard deck still lines up with the music.
  assert.deepEqual(offers(1), [true, true]);
  decks[1].fader = 1;
  assert.deepEqual(offers(0), [true, true]);
  // The crossfader can silence it too.
  Object.assign(decks[1], { assign: 1 });
  board.cross = -1;
  assert.deepEqual(offers(0), [false, false]);
  // In a rehearsal with Master down, every playing deck counts.
  board.master = 0;
  assert.deepEqual(offers(0), [true, true]);
});
