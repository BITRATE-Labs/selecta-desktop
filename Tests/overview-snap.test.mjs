import assert from "node:assert/strict";
import test from "node:test";
import { SnapGuide } from "../src/snap-guide.ts";
import {
  guideOpacity,
  overviewSnap,
  previewCount,
} from "../src/snap-overview.ts";
import { snapHead } from "../src/snap-motion.ts";
import { position } from "../src/transport-view.ts";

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

test("several distant guides fade into view without taking a free seek", () => {
  const decks = pair(),
    previews = [];
  const pick = (at) =>
    overviewSnap(decks, 0, 1, () => [], hz, {
      at: at * hz,
      width: 480,
      previews,
    });
  assert.equal(pick(82.25), undefined);
  assert.equal(previews.length, 4);
  assert.deepEqual(
    previews.map((p) => p / hz).sort((a, b) => a - b),
    [58.25, 74.25, 90.25, 106.25],
  );
  assert.equal(pick(74.25).destination, previews[0]);
  for (let x = 1; x <= 56; x++) {
    assert.ok(guideOpacity(x) < guideOpacity(x - 1));
    assert.equal(guideOpacity(-x), guideOpacity(x));
  }
  assert.equal(guideOpacity(0), 1);
  assert.equal(guideOpacity(57), 0);
  decks[0].playing = false;
  assert.equal(pick(74.25), undefined);
  assert.deepEqual(previews, []);
});

test("every displayed line in a dense mix is distinct and can be clicked at its own position", () => {
  const decks = [deck(0, 40.125), deck(1, 160)];
  for (const d of decks) d.length = 300 * hz;
  const points = [
    [50, 85, 119, 140, 179, 210, 256],
    [52, 79, 109, 114, 149, 178, 199, 210, 256, 277],
  ].map((rows) =>
    rows.map((t, n) => ({
      role: n % 3 ? "phrase" : "drop",
      at: t * hz,
      key: "marker-" + n,
    })),
  );
  const width = 473,
    pixel = decks[1].length / width;
  const pick = (at, previews) =>
    overviewSnap(decks, 0, 1, (i) => points[i], hz, { width, at, previews });
  const previews = [];
  for (let t = 0; t < 300; t += 0.5) {
    const position = t * hz;
    const hit = pick(position, previews);
    assert.ok(previews.length <= previewCount);
    assert.equal(hit?.destination, pick(position)?.destination);
    if (hit) assert.equal(hit.destination, previews[0]);
    for (const [i, p] of previews.entries()) {
      assert.ok(
        previews.slice(0, i).every((q) => Math.abs(q - p) >= 3 * pixel),
      );
      assert.ok(Math.abs(p - position) < 56 * pixel);
      assert.equal(pick(p)?.destination, p);
    }
  }
});

test("pending snap follows the same clock from the first draw to the projection horizon", () => {
  const decks = [deck(0, 40.125), deck(1, 160, false, 100)];
  Object.assign(decks[1], { sync: true, leader: 0 });
  const guide = new SnapGuide(hz);
  const tracks = [70, 156].map((t) => ({
    mine: { cues: [{ at: t * hz, key: "entry" }] },
  }));
  guide.update({ decks, tempo_master: 0 }, tracks, new Map());
  const frame = {
    decks: [
      { ...decks[0], speed: 1, remaining: 0 },
      { ...decks[1], speed: 0 },
    ],
    history: [80, 0],
    when: 1000,
  };
  guide.advance(frame, 1040);
  const pick = guide.near(1, 121 * hz, 500);
  const motion = guide.motion(1, pick);
  assert.equal(motion.align.at, 70 * hz);
  assert.equal(motion.value, 156 * hz);
  const head = snapHead(motion, frame);
  assert.equal(head.history, 80);
  assert.equal(head.speed, 1.2);
  for (const ms of [-70, 0, 40, 100, 180, 360]) {
    guide.advance(frame, frame.when + ms);
    const selected = guide.near(1, 121 * hz, 500);
    const expected = position(head, ms, decks[1].length, head.history);
    assert.ok(Math.abs(expected - selected.destination) < 1e-6);
  }
  for (const edit of [
    { id: "other" },
    { rev: 2 },
    { starts: 2 },
    { speed: 0 },
    { remaining: 8 },
    { loop_in: 5, loop_out: 6 },
  ]) {
    assert.equal(
      snapHead(motion, { ...frame, decks: [{ ...frame.decks[0], ...edit }] }),
      undefined,
    );
  }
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

test("an overview pointer update reads each deck once and sees new cues on the next move", () => {
  const decks = [...pair(), deck(2, 10.25, true), deck(3, 10.25, true)];
  const marks = [[], [], [], []];
  const reads = [0, 0, 0, 0];
  const points = (i) => {
    reads[i]++;
    return marks[i];
  };
  const pointer = { at: 74.25 * hz, width: 960, previews: [] };
  const pick = () => overviewSnap(decks, 0, 1, points, hz, pointer);
  assert.equal(pick().destination, 74.25 * hz);
  assert.deepEqual(reads, [1, 1, 1, 1]);
  marks[0] = [{ at: 23 * hz, key: "manual" }];
  marks[1] = [{ at: 88 * hz, key: "manual" }];
  assert.equal(pick().destination, 75.25 * hz);
  assert.equal(pointer.previews[0], 75.25 * hz);
  assert.deepEqual(reads, [2, 2, 2, 2]);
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

test("tracks with 64-beat phrases only offer whole phrases, whatever cues sit inside them", () => {
  const beat = (60 * hz) / 174;
  const decks = [0, 1, 2].map((i) => deck(i, 0, i < 2, 174));
  decks[0].pos = 200 * beat;
  decks[1].pos = 264 * beat;
  const phrases = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => ({
    at: n * 64 * beat,
    role: ["intro", "drop", "break"][n % 3],
  }));
  const points = [
    [...phrases, { at: 36 * beat }, { at: 336 * beat, key: "a", slot: 0 }],
    [...phrases, { at: 272 * beat, role: "bass" }],
    [...phrases, { at: 36 * beat }, { at: 224 * beat, key: "b", slot: 0 }],
  ].map((list) => list.sort((a, b) => a.at - b.at));
  const sweep = () => {
    const seen = new Set();
    for (let at = 1; at < 600; at += 1.5) {
      const previews = [];
      overviewSnap(decks, 0, 2, (i) => points[i], hz, {
        at: at * beat,
        width: 1400,
        previews,
      });
      for (const p of previews) seen.add(Math.round(p / beat) % 64);
    }
    return [...seen];
  };
  assert.deepEqual(sweep(), [200 % 64]);
  // Cues with one name are a pair the DJ made, so that line stays.
  points[0].find((p) => p.key).label = "vocal";
  points[2].find((p) => p.key).label = "vocal";
  assert.deepEqual(
    sweep().sort((a, b) => a - b),
    [200 % 64, (224 - 336 + 200) % 64],
  );
  // A section halfway through a phrase brings the half phrases back.
  points[2] = [...points[2], { at: 672 * beat, role: "break" }];
  assert.ok(sweep().includes((200 + 32) % 64));
});
