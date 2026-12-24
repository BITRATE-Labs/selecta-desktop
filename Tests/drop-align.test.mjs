import test from "node:test";
import assert from "node:assert/strict";
import { dropLeader, planDrop } from "../src/drop-align.ts";
const beat = 24000;
function deck(pos = 0, drop = 128, bpm = 120) {
  const unit = (48000 * 60) / bpm;
  return {
    id: String(drop),
    rev: 1,
    length: unit * 512,
    pos: unit * pos,
    marks: { bpm, grid: 0, drop: unit * drop, cue: 0 },
    range: 6,
    playing: pos > 0,
    loop_in: 0,
    loop_out: 0,
  };
}
const marker = (at, kind = "phrase", origin = "detected") => ({
  at: at * beat,
  kind,
  origin,
});
const timeline = (d) => ({
  id: d.id,
  phrases: [
    marker(0, "phrase", "estimated"),
    ...(d.marks.drop > 64 * beat ? [marker(64, "phrase", "estimated")] : []),
    ...(d.marks.drop
      ? [{ at: d.marks.drop, kind: "drop", origin: "imported" }]
      : []),
    ...(d.marks.drop === 128 * beat
      ? [marker(192, "phrase", "estimated")]
      : []),
  ],
});
const plan = (
  ref,
  target,
  source = timeline(ref),
  incoming = timeline(target),
) => planDrop(ref, target, source, incoming, 120, 48000);
test("a rolling master and a different native BPM get equal lead times", () => {
  const a = deck(100.25),
    b = deck(0, 64, 125);
  const p = plan(a, b);
  assert.equal(p.at, 128 * beat);
  assert.equal(p.targetAt, 64 * 23040);
  assert.ok(Math.abs(p.destination - 36.25 * 23040) < 0.001);
});
test("prefer the first incoming drop even when a later one is closer to the playhead offset", () => {
  const p = plan(deck(104), deck(0, 128), undefined, {
    phrases: [marker(64, "drop"), marker(128, "drop")],
  });
  assert.equal(p.targetAt, 64 * beat);
});
test("after a drop, use the second phrase, with a real change cue ahead of the 16 bar fallback", () => {
  assert.equal(plan(deck(141), deck(0, 64)).at, 192 * beat);
  assert.equal(
    plan(deck(141), deck(0, 64), {
      phrases: [marker(128, "drop"), marker(188)],
    }).at,
    188 * beat,
  );
});
test("a breakdown cancels invented phrase boundaries", () => {
  assert.equal(
    plan(deck(141), deck(0, 64), {
      phrases: [marker(156, "break"), marker(220, "phrase", "estimated")],
    }),
    undefined,
  );
});
test("use a named memory cue and preserve beat phase for an off-grid marker", () => {
  const p = plan(deck(100), deck(0, 0), undefined, {
    phrases: [marker(64.21, "drop", "imported")],
    mine: { cues: [{ at: 64.21 * beat, name: "Drop", key: "d" }] },
  });
  assert.ok(Math.abs(p.targetAt - 64 * beat) < 0.001);
});
test("abstain on bad timing, out-of-range, looping, held, playing and missing grids", () => {
  for (const a of [
    { playing: false },
    { loop_out: beat },
    { holding: true },
    { has_grid: false },
    { jog: { touch: true } },
  ])
    assert.equal(plan({ ...deck(100), ...a }, deck(0, 64)), undefined);
  for (const b of [
    deck(0, 0),
    deck(0, 8),
    deck(0, 64, 160),
    { ...deck(0, 64), playing: true },
    { ...deck(0, 64), has_grid: false },
  ])
    assert.equal(plan(deck(100), b), undefined);
});
test("a saved double beats the generic drop, even without automatic drop analysis", () => {
  const a = deck(100),
    b = deck(0, 64);
  const groups = [
    [
      { id: a.id, at: 144 * beat },
      { id: b.id, at: 96 * beat },
    ],
  ];
  for (const marks of [b.marks, { ...b.marks, drop: 0 }]) {
    const p = planDrop(
      a,
      { ...b, marks },
      timeline(a),
      timeline({ ...b, marks }),
      120,
      48000,
      groups,
    );
    assert.equal(p.at, 144 * beat);
    assert.equal(p.targetAt, 96 * beat);
    assert.equal(p.destination, 52 * beat);
  }
});
test("skip past, unreachable or unrelated doubles and never combine separate groups", () => {
  const a = deck(100),
    b = deck(0, 64);
  const groups = [
    [
      { id: a.id, at: 92 * beat },
      { id: b.id, at: 60 * beat },
    ],
    [
      { id: a.id, at: 165 * beat },
      { id: b.id, at: 16 * beat },
    ],
    [{ id: a.id, at: 120 * beat }],
    [{ id: b.id, at: 32 * beat }],
  ];
  assert.equal(
    planDrop(a, b, timeline(a), timeline(b), 120, 48000, groups).at,
    128 * beat,
  );
});
import { choosePhrase, preparedPosition } from "../src/drop-align.ts";
test("a 96-beat build fits the second phrase better than a drop in 24 beats", () => {
  const a = deck(104),
    b = deck(0, 160);
  const incoming = {
    phrases: [
      marker(64),
      marker(128, "hype", "estimated"),
      marker(160, "drop"),
    ],
  };
  const result = choosePhrase(
    [a, b],
    [timeline(a), incoming],
    1,
    0,
    120,
    48000,
    [],
    "one",
  );
  assert.equal(result.at, 192 * beat);
  assert.equal(result.destination, 72 * beat);
  assert.equal(preparedPosition(b, incoming, "one", 48000), 64 * beat);
});
test("tempo master can be in a break while another deck supplies the drop", () => {
  const a = deck(100, 0),
    ref = deck(100, 156),
    b = deck(0, 128);
  const result = choosePhrase(
    [a, ref, b],
    [{ phrases: [marker(96, "break")] }, timeline(ref), timeline(b)],
    2,
    0,
    120,
    48000,
    [],
    "one",
  );
  assert.equal(result.side, 1);
  assert.equal(result.at, 156 * beat);
});
test("ordinary phrases count when there is no drop on the reference", () => {
  const result = choosePhrase(
    [deck(100, 0), deck(0, 64)],
    [{ phrases: [marker(128)] }, timeline(deck(0, 64))],
    1,
    0,
    120,
    48000,
    [],
    "one",
  );
  assert.equal(result.at, 128 * beat);
});
test("ignore mismatched tempo, off-phase and stopped sources", () => {
  const a = deck(100),
    b = deck(0, 64);
  for (const other of [deck(100, 156, 140), deck(100.4, 156), deck(0, 56)]) {
    assert.equal(
      choosePhrase(
        [a, other, b],
        [a, other, b].map(timeline),
        2,
        0,
        120,
        48000,
        [],
        "one",
      ).side,
      0,
    );
  }
});
test("saved mix on a different deck outranks the master's drop", () => {
  const a = deck(100),
    ref = deck(100, 142),
    b = deck(0, 64);
  const result = choosePhrase(
    [a, ref, b],
    [a, ref, b].map(timeline),
    2,
    0,
    120,
    48000,
    [
      [
        { id: ref.id, at: 132 * beat },
        { id: b.id, at: 60 * beat },
      ],
    ],
    "one",
  );
  assert.equal(result.side, 1);
  assert.equal(result.at, 132 * beat);
});
test("paused preparation respects first memory even with an earlier pad", () => {
  const b = deck(0, 128);
  assert.equal(
    preparedPosition(
      b,
      {
        mine: {
          cues: [
            { at: beat, slot: 0 },
            { at: beat * 2, key: "m" },
          ],
        },
      },
      "memory",
      48000,
    ),
    2 * beat,
  );
  assert.equal(preparedPosition(b, timeline(b), "two", 48000), 0);
  assert.equal(preparedPosition(b, timeline(b), "drop", 48000), 128 * beat);
});
test("24 beats to the first drop can instead line up with the second phrase", () => {
  const result = plan(deck(104), deck(0, 128));
  assert.equal(result.at, 192 * beat);
  assert.equal(result.destination, 40 * beat);
});
test("the first drop setting takes the earliest safe entry", () => {
  const result = planDrop(
    deck(104),
    deck(0, 128),
    timeline(deck(104)),
    timeline(deck(0, 128)),
    120,
    48000,
    [],
    "drop",
  );
  assert.equal(result.at, 128 * beat);
});
test("when the preferred entry is between two phrases, start earlier on the incoming track", () => {
  for (const pos of [96, 96.4]) {
    const result = plan(deck(pos), deck(0, 128));
    assert.equal(result.at, 192 * beat);
    assert.ok(result.destination < 64 * beat);
  }
});
test("the earlier incoming entry also wins across two reference decks", () => {
  const a = deck(96),
    ref = deck(160, 256),
    b = deck(0, 128);
  // Master drops in 32, another deck has 96 beats until its next drop.

  const result = choosePhrase(
    [a, ref, b],
    [
      { phrases: [marker(128, "drop"), marker(144, "break")] },
      timeline(ref),
      timeline(b),
    ],
    2,
    0,
    120,
    48000,
    [],
    "one",
  );
  assert.equal(result.side, 1);
  assert.equal(result.destination, 32 * beat);
});

import { loadStart } from "../src/drop-align.ts";
test("Live load starts at zero with only parked decks or when replacing the sole playing deck", () => {
  const choice = { mode: "auto", start: "one" };
  const board = { decks: [deck(50), deck()], tempo_master: 0 };
  assert.equal(loadStart(board, 0, choice), "beginning");
  assert.equal(loadStart(board, 1, choice), "one");
  board.decks[0].playing = false;
  assert.equal(loadStart(board, 1, choice), "beginning");
  assert.equal(
    loadStart(board, 1, { mode: "assisted", start: "one" }),
    "beginning",
  );
  assert.equal(
    loadStart(board, 1, { mode: "classic", start: "cue" }),
    "beginning",
  );
  assert.equal(
    loadStart({ decks: [deck(25), deck(50), deck()] }, 2, choice),
    "one",
  );
});
test("a parked cue after the first drop cannot veto a valid automatic lead-in", () => {
  const b = deck();
  b.pos = b.marks.cue = 160 * beat;
  const result = plan(deck(64), b);
  assert.equal(result?.destination, 64 * beat);
  assert.equal(b.marks.cue, 160 * beat);
});

test("a drop parked just behind its cue after beat correction still gets a lead-in", () => {
  const b = deck(0, 128.1);
  b.pos = b.marks.cue = b.marks.drop;
  assert.equal(plan(deck(64), b)?.destination, 64 * beat);
});
test("a short intro can enter on a 16-beat subdivision when the next phrase is too far", () => {
  const b = deck(0, 32);
  b.pos = b.marks.cue = b.marks.drop;
  const result = plan(deck(75), b);
  assert.equal(result?.at, 96 * beat);
  assert.equal(result?.destination, 11 * beat);
});

test("a short intro still loads before the drop when no safe sync is available", () => {
  const b = deck(0, 16);
  b.pos = b.marks.cue = b.marks.drop;
  assert.equal(preparedPosition(b, timeline(b), "one", 48000), 0);
  assert.equal(preparedPosition(b, timeline(b), "cue", 48000), b.marks.cue);
  assert.equal(preparedPosition(b, timeline(b), "drop", 48000), b.marks.drop);
});
test("early and late imported markers preserve phase without changing track data", () => {
  for (const offset of [-0.18, -1 / beat, 1 / beat, 0.18]) {
    const b = deck(0, 128 + offset);
    b.pos = b.marks.cue = b.marks.drop;
    const before = globalThis.structuredClone(b);
    const pair = plan(deck(64), b);
    assert.ok(Math.abs(pair.destination - 64 * beat) < 0.001);
    assert.deepEqual(b, before);
  }
});

test("a double-click can keep a clock when several tracks play without an active master", () => {
  const quiet = { ...deck(80), fader: 0 },
    audible = deck(100),
    incoming = deck();
  assert.equal(
    dropLeader({ decks: [quiet, audible, incoming], tempo_master: 2 }, 2),
    1,
  );
  assert.equal(dropLeader({ decks: [quiet, audible, incoming] }, 2), 1);
});

test("a matching named cue on another deck can rescue a load with no detected drop", () => {
  const cue = (at, name) => ({
    mine: { cues: [{ key: name, at: at * beat, name }] },
  });
  const decks = [deck(80), deck(100, 0), deck(0, 0)];
  const result = choosePhrase(
    decks,
    [{}, cue(149, "Chorus"), cue(64, "chorus")],
    2,
    0,
    120,
    48000,
    [],
    "one",
  );
  assert.equal(result?.side, 1);
  assert.equal(result.destination, 15 * beat);
  assert.equal(
    choosePhrase(
      decks,
      [{}, cue(149, "Chorus"), cue(64, "Outro")],
      2,
      0,
      120,
      48000,
      [],
      "one",
    ),
    undefined,
  );
});

test("Live load off still opens at zero and keeps the 44.137 second cue", () => {
  const d = deck();
  d.marks.cue = 2118576;
  const board = { decks: [d, deck()] };
  const choice = { mode: "classic", start: "cue" };
  assert.equal(preparedPosition(d, {}, loadStart(board, 0, choice), 48000), 0);
  assert.equal(loadStart(board, 0, choice, false), "cue");
  board.decks[1].playing = true;
  assert.equal(loadStart(board, 0, choice), "cue");
  assert.equal(d.marks.cue, 2118576);
});
test("the selected drop controls preparation and alignment, including frame zero for paused loads", () => {
  const b = deck();
  const incoming = {
    phrases: [marker(0, "drop", "manual"), marker(96, "drop", "manual")],
    primary_drop: 96 * beat,
  };
  assert.equal(preparedPosition(b, incoming, "drop", 48000), 96 * beat);
  assert.equal(plan(deck(100), b, undefined, incoming).targetAt, 96 * beat);
  assert.equal(
    preparedPosition(b, { ...incoming, primary_drop: 0 }, "drop", 48000),
    0,
  );
  assert.equal(preparedPosition(b, { phrases: [] }, "drop", 48000), undefined);
});

test("the supplier's selected drop takes precedence over local library choices", () => {
  const b = deck(0, 128);
  const incoming = {
    roomGrid: undefined,
    primary_drop: 64 * beat,
    phrases: [marker(64, "drop"), marker(128, "drop")],
  };
  assert.equal(preparedPosition(b, incoming, "drop", 48000), 64 * beat);
  b.marks.drop = 0;
  assert.equal(
    preparedPosition(
      b,
      { ...incoming, primary_drop: 128 * beat },
      "drop",
      48000,
    ),
    128 * beat,
  );
});
