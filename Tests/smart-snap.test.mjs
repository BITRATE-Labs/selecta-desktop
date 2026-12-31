import { activeTags } from "../src/mix-marks.ts";
import test from "node:test";
import assert from "node:assert/strict";
import {
  buttonSnap,
  doubling,
  landmarks,
  smartSnap,
  snapLeader,
  snapAcrossDecks,
} from "../src/smart-snap.ts";

const deck = (pos = 10, playing = false) => ({
  pos,
  playing,
  length: 300,
  marks: { bpm: 120, cue: 0, drop: 0 },
});
const snap = (a, b, m = deck(), f = deck(), rate = 120) =>
  smartSnap([a, b], m, f, 120, rate, 1);
test("pairs use both playheads and the follower's actual speed", () => {
  const a = [{ at: 15 }],
    b = [{ at: 16 }, { at: 20 }];
  assert.deepEqual(snap(a, b).index, [0, 0]);
  assert.deepEqual(snap(a, b, deck(), deck(15)).index, [0, 1]);
  assert.deepEqual(snap(a, b, deck(), deck(), 240).index, [0, 1]);
});
test("a usable drop pair beats a nearer unrelated marker, not a distant jump", () => {
  const a = [{ at: 12 }, { at: 15, role: "drop" }];
  const b = [
    { at: 12, role: "intro" },
    { at: 15, role: "drop" },
  ];
  assert.deepEqual(snap(a, b).index, [1, 1]);
  b[1].at = 100;
  assert.deepEqual(snap(a, b).index, [1, 0]);
});
test("nearby matching names and hot slots can each win", () => {
  for (const match of [{ label: "vocal" }, { slot: 0 }]) {
    const a = [{ at: 14, ...match }],
      b = [{ at: 14 }, { at: 14.5, ...match }];
    assert.deepEqual(snap(a, b).index, [0, 1]);
  }
});
test("while playing, prefer enough time to confirm and keep imminent fallback", () => {
  const list = [{ at: 10.5 }, { at: 14 }];
  assert.deepEqual(
    snap(list, list, deck(10, true), deck(10, true)).index,
    [1, 1],
  );
  assert.deepEqual(
    snap(list.slice(0, 1), list.slice(0, 1), deck(10, true), deck(10, true))
      .index,
    [0, 0],
  );
});
test("reject passed, unreachable and stopped pairs", () => {
  assert.equal(snap([{ at: 10 }], [{ at: 25 }]), undefined);
  assert.equal(snap([{ at: 45 }], [{ at: 12 }]), undefined);
  assert.equal(snap([{ at: 15 }], [{ at: 12 }], deck(), deck(), 0), undefined);
  assert.equal(snap([], []), undefined);
});
test("a saved hot cue on an automatic drop keeps both signals, respecting overrides", () => {
  const song = {
    phrases: [
      { at: 20, origin: "manual", kind: "drop", bass_at: 22 },
      { at: 25, kind: "drop", origin: "imported" },
    ],
    source: {
      cues: [
        { key: "hidden", at: 14 },
        { key: "replaced", slot: 0, at: 16 },
      ],
    },
    mine: {
      hidden: ["hidden"],
      cues: [
        { at: 20, key: "pad", slot: 0, name: "Impact" },
        { at: 25, key: "mem", name: "Drop 2" },
      ],
    },
  };
  const points = landmarks(deck(), song, true);
  assert.deepEqual(
    points.map((p) => p.at),
    [0, 20, 22, 25],
  );
  assert.equal(points[1].role, "drop");
  assert.equal(points[1].slot, 0);
  assert.equal(points[2].role, "bass");
  assert.equal(points[3].role, "drop");
  assert.deepEqual(
    landmarks(deck(), song, false).map((p) => p.at),
    [0, 25],
  );
});
test("a waveform click aligns future cues even when both are far from the click", () => {
  const lists = [[{ at: 60, role: "drop" }], [{ at: 90, role: "drop" }]];
  const click = (at, speed = 120) =>
    smartSnap(lists, deck(50, true), deck(120), 120, speed, 1, {
      at,
      tolerance: 0.5,
    })?.destination;
  assert.equal(click(80.3), 80);
  assert.equal(click(70.1, 240), 70);
  assert.equal(click(82), undefined);
  assert.equal(click(90), undefined);
});

test("only one other playing deck can anchor a moving master", () => {
  const decks = [true, false, true, false].map((playing) => ({
    playing,
    length: 100,
  }));
  assert.equal(snapLeader(decks, 0, 0), 2);
  assert.equal(snapLeader(decks, 0, 2), 0);
  decks[3].playing = true;
  assert.equal(snapLeader(decks, 0, 0), undefined);
  decks[2].playing = decks[3].playing = false;
  assert.equal(snapLeader(decks, 0, 0), undefined);
});

test("a pair of saved cues outranks phrases, and a single one keeps to them", () => {
  const auto = { at: 15, role: "drop" };
  for (const pad of [{ key: "memory" }, { key: "hot", slot: 0 }]) {
    const choices = [auto, { at: 15.5, ...pad }];
    assert.deepEqual(snap([auto], choices).index, [0, 0]);
    assert.deepEqual(snap(choices, [auto]).index, [0, 0]);
    assert.deepEqual(snap(choices, choices).index, [1, 1]);
    choices[1].at = 100;
    assert.deepEqual(snap(choices, choices).index, [0, 0]);
  }
});

test("a whole phrase on one deck wins over a deck past its last section", () => {
  const every = (n) =>
    Array.from({ length: n }, (_, i) => ({ at: i * 64, role: "phrase" }));
  const decks = [100, 548, 10].map((pos, i) => ({
    ...deck(pos, i !== 2),
    id: String(i),
    length: 640,
    marks: { bpm: 60, grid: 0, cue: 0 },
    pitch: 0,
    fader: 1,
  }));
  const marks = [every(10), [...every(9), { at: 588 }], every(10)];
  const pick = () => buttonSnap(decks, 0, 2, (i) => marks[i], 1);
  assert.deepEqual([pick().side, pick().destination], [0, 36]);
  // With nothing better, the leftover cue still counts.
  marks[0] = [];
  assert.deepEqual([pick().side, pick().destination], [1, 24]);
});

test("synced Smart Snap corrects either side of the beat without moving the saved cues", () => {
  const master = deck(10.125, true);
  master.marks.grid = 0.125;
  const follower = deck(10);
  follower.marks.grid = 0.25;
  follower.sync = true;
  for (const error of [-0.04, 0.04]) {
    const point = { at: 16.25 + error, key: "memory" };
    const result = snap([{ at: 15.125 }], [point], master, follower);
    assert.equal(result.destination, 11.25);
    assert.equal(result.targetAt, 16.25);
    assert.equal(point.at, 16.25 + error);
  }
  follower.sync = false;
  assert.equal(
    snap([{ at: 15.125 }], [{ at: 16.29 }], master, follower).destination,
    16.29 - 5,
  );
});

test("Smart Snap matches fractional phase across different source BPMs", () => {
  const master = deck(10.125, true),
    follower = deck(10);
  master.marks.grid = 0;
  follower.marks = { ...follower.marks, bpm: 60, grid: 0.1 };
  follower.sync = true;
  const result = snap([{ at: 15.04 }], [{ at: 21.12 }], master, follower);
  assert.ok(Math.abs(result.destination - 11.35) < 1e-8);
});
test("a synced overview click can line up an earlier phrase inside the click tolerance", () => {
  const master = deck(10, true),
    follower = deck(90);
  master.marks.grid = follower.marks.grid = 0;
  follower.sync = true;
  const click = (at) =>
    smartSnap([[{ at: 15 }], [{ at: 25.04 }]], master, follower, 120, 120, 1, {
      at,
      tolerance: 0.2,
    });
  assert.equal(click(20.1)?.destination, 20);
  assert.equal(click(20.5), undefined);
  assert.equal(
    snap([{ at: 15 }], [{ at: 25.04 }], master, follower),
    undefined,
  );
});

test("a saved mix breaks close ties without jumping to a distant phrase", () => {
  const a = { ...deck(), id: "a" },
    b = { ...deck(), id: "b" };
  const song = {
    mine: {
      cues: [15, 16, 95].map((at) => ({ at, key: String(at), name: "" })),
    },
  };
  const choose = (at) => {
    const tags = activeTags(
      [
        [
          { id: "a", at },
          { id: "b", at },
        ],
        [
          { id: "a", at: 15 },
          { id: "c", at: 15 },
        ],
      ],
      ["a", "b", "c"],
    );
    return snap(
      landmarks(a, song, true, tags.get("a")),
      landmarks(b, song, true, tags.get("b")),
      a,
      b,
    );
  };
  assert.deepEqual(choose(16).index, [2, 2]);
  assert.equal(choose(16).reason, "Marked mix");
  assert.deepEqual(choose(95).index, [1, 1]);
});
test("32 beats either way favors rewinding, even within one beat of a tie", () => {
  for (const extra of [0, 0.45]) {
    const a = [{ at: 30 }, { at: 62 + extra }],
      b = [{ at: 46 }];
    for (const order of [a, [...a].reverse()]) {
      const result = snap(order, b, deck(10), deck(10));
      // Use enough elapsed time on the follower to rewind a full 32 beats.
      const choice = snap(order, [{ at: 86 }], deck(10), deck(50));
      assert.ok(Math.abs(choice.destination - (34 - extra)) < 1e-6);
      assert.equal(result.destination, 26);
    }
  }
});
test("half a beat of sync correction favors the earlier beat", () => {
  const a = deck(10),
    b = deck(10);
  a.marks.grid = b.marks.grid = 0;
  b.sync = true;
  assert.equal(snap([{ at: 15 }], [{ at: 16.25 }], a, b).targetAt, 16);
});

test("Smart Snap and waveform clicks use the playing deck with a reachable cue when the master has none", () => {
  const decks = [0, 1, 2].map((i) => ({
    ...deck(10, i !== 2),
    id: String(i),
    marks: { bpm: 120, grid: 0 },
    pitch: 0,
  }));
  const marks = [[], [{ at: 15 }], [{ at: 25 }]];
  const pick = (click) =>
    snapAcrossDecks(decks, 0, 2, (i) => marks[i], 1, click);
  assert.equal(pick()?.side, 1);
  assert.equal(pick({ at: 20, tolerance: 0.25 })?.destination, 20);
  decks[1].pos += 0.2;
  assert.equal(pick(), undefined);
  decks[1].pos = 10;
  decks[1].playing = false;
  assert.equal(pick(), undefined);
});

test("an audible saved pairing wins over a generic master match", () => {
  const decks = [0, 1, 2].map((i) => ({
    ...deck(10, i !== 2),
    id: String(i),
    marks: { bpm: 120, grid: 0 },
    pitch: 0,
  }));
  const marks = [
    [{ at: 15 }],
    [{ at: 15.5, mixes: [1] }],
    [{ at: 15, mixes: [1] }],
  ];
  assert.equal(snapAcrossDecks(decks, 0, 2, (i) => marks[i], 1)?.side, 1);
});

test("a new load parked at its first cue can still use that cue", () => {
  const a = deck(10, true),
    b = deck(25);
  b.marks.cue = b.pos;
  b.starts = 0;
  const pair = () =>
    snapAcrossDecks([a, b], 0, 1, (i) => [{ at: i ? 25 : 15 }], 1);
  assert.equal(pair()?.destination, 20);
  b.starts = 1;
  assert.equal(pair(), undefined);
});
test("empty timelines suppress stale transport drops and incidental cue labels", () => {
  const d = deck();
  d.marks.drop = 20;
  const song = {
    phrases: [],
    mine: { cues: [{ key: "idea", at: 16, name: "drop idea" }] },
  };
  assert.deepEqual(
    landmarks(d, song, true).map((p) => [p.at, p.role]),
    [
      [0, undefined],
      [16, undefined],
    ],
  );
});
test("estimates lose close snap ties and cannot supply a drop", () => {
  const points = landmarks(
    deck(),
    {
      phrases: [
        { at: 14, kind: "phrase", origin: "estimated" },
        { at: 15, kind: "phrase", origin: "manual" },
        { at: 19, kind: "drop", origin: "estimated" },
      ],
    },
    true,
  );
  assert.deepEqual(
    points.map((p) => p.at),
    [0, 14, 15],
  );
  assert.deepEqual(snap(points, points).index, [2, 2]);
});
test("half and double follow the rule of the engine", () => {
  for (const [own, tempo, n] of [
    [87, 174, -1],
    [86.9, 174, -1],
    [95, 174, -1],
    [97, 174, 0],
    [105, 174, 0],
    [128, 174, 0],
    [174, 87, 1],
    [105, 87, 0],
    [174, 0, 0],
  ])
    assert.equal(doubling(own, tempo), n, own + " under " + tempo);
});
