import test from "node:test";
import assert from "node:assert/strict";
import { dropLeader, planDrop } from "../src/drop-align.ts";
import { leadingDecks } from "../src/silence-rule.ts";
import { compatibleClock } from "../src/smart-snap.ts";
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
test("abstain on bad timing, looping, held, playing and missing grids", () => {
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
    { ...deck(0, 64), playing: true },
    { ...deck(0, 64), has_grid: false },
  ])
    assert.equal(plan(deck(100), b), undefined);
  assert.ok(plan(deck(100), deck(0, 64, 80)), "any distance in tempo");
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
test("a 96-beat build still meets the drop in 24 beats", () => {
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
  assert.equal(result.at, 128 * beat);
  assert.equal(result.destination, 136 * beat);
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
test("with 24 beats to the first drop, both drops land together", () => {
  const result = plan(deck(104), deck(0, 128));
  assert.equal(result.at, 128 * beat);
  assert.equal(result.destination, 104 * beat);
});
test("live entry places the incoming build or drop on the next playing phrase", () => {
  const a = deck(104),
    b = deck(0, 160);
  const song = {
    phrases: [
      marker(0),
      marker(64, "build"),
      marker(128, "hype"),
      marker(160, "drop"),
    ],
  };
  const get = (leadIn, incoming = song) =>
    choosePhrase(
      [a, b],
      [timeline(a), incoming],
      1,
      0,
      120,
      48000,
      [],
      "one",
      undefined,
      leadIn,
    );
  const drop = get(false),
    lead = get(true);
  assert.equal(drop.at, 128 * beat);
  assert.equal(drop.targetAt, 160 * beat);
  assert.equal(lead.at, 128 * beat);
  assert.equal(lead.targetAt, 64 * beat);
  assert.equal(lead.destination, 40 * beat);
  // No room before the lead-in. The drop itself is still reachable.
  assert.equal(
    get(true, { phrases: [marker(0), marker(32, "drop")] }).targetAt,
    32 * beat,
  );
  assert.equal(get(true, { phrases: [] }), undefined);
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
test("halfway between two lines, the coming drop wins", () => {
  for (const pos of [96, 96.4])
    assert.equal(plan(deck(pos), deck(0, 128)).at, 128 * beat);
});
test("the nearer drop also wins across two reference decks", () => {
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
  assert.equal(result.side, 0);
  assert.equal(result.destination, 96 * beat);
});

import { loadStart, noMatch } from "../src/drop-align.ts";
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
  const mix = { cross: 0, master: 1 },
    open = { trim: 1, fader: 1, assign: 0, playing: true };
  const quiet = { ...deck(80), ...open, fader: 0 },
    audible = { ...deck(100), ...open },
    incoming = deck();
  const decks = [quiet, audible, incoming];
  assert.equal(dropLeader({ ...mix, decks, tempo_master: 2 }, 2), 1);
  assert.equal(dropLeader({ ...mix, decks }, 2), 1);
  // Nobody hears either of them: the first one that plays.
  assert.equal(dropLeader({ ...mix, master: 0, decks }, 2), 0);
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

// Real drum and bass tempo, so a line never falls on a whole frame.
const step = (48000 * 60) / 174;
const track = (id, rows, length, pos = 0) => ({
  deck: {
    id,
    rev: 1,
    length: Math.round(length * step),
    pos: pos * step,
    marks: { bpm: 174, grid: 0, drop: 0, cue: 0 },
    range: 6,
    playing: pos > 0,
    loop_in: 0,
    loop_out: 0,
  },
  song: {
    phrases: rows.map(([at, kind, origin = "detected"]) => ({
      at: Math.round(at * step),
      kind,
      origin,
    })),
  },
});
const incoming = [
  [0, "intro"],
  [64, "build"],
  [128, "drop"],
  [192, "phrase"],
  [256, "break"],
];
// Where the new drop lands on the reference, in beats.
function lands(
  rows,
  pos,
  { length = 576, start = "one", next = incoming } = {},
) {
  const a = track("a", rows, length, pos),
    b = track("b", next, 320);
  const pair = planDrop(a.deck, b.deck, a.song, b.song, 174, 48000, [], start);
  return pair && Math.round(pair.at / step);
}
const before = [
  [0, "intro"],
  [64, "build"],
  [128, "drop"],
];
const after = [
  [448, "build"],
  [512, "drop"],
];
for (const [name, rows] of Object.entries({
  "two phrases": [...before, [192, "phrase"], [256, "break"], ...after],
  "four phrases": [
    ...before,
    [192, "phrase"],
    [256, "phrase"],
    [320, "phrase"],
    [384, "break"],
    ...after,
  ],
  "hype halfway through the first phrase": [
    ...before,
    [160, "hype"],
    [192, "phrase"],
    [256, "break"],
    ...after,
  ],
  "a second phrase marked hype": [
    ...before,
    [192, "hype"],
    [256, "break"],
    ...after,
  ],
  "pieces of 32 beats": [
    ...before,
    [160, "phrase"],
    [192, "phrase"],
    [224, "phrase"],
    [256, "break"],
    ...after,
  ],
  "only drops marked": [
    [128, "drop"],
    [512, "drop"],
  ],
  "only drop and break marked": [
    [128, "drop"],
    [256, "break"],
    [512, "drop"],
  ],
  "a second drop marker": [
    ...before,
    [192, "drop"],
    [256, "phrase"],
    [320, "break"],
    ...after,
  ],
}))
  test("a load during a drop lands on its second phrase: " + name, () => {
    for (const start of ["one", "two", "drop"])
      for (const left of [56, 40, 24, 16, 8, 5])
        assert.equal(lands(rows, 192 - left, { start }), 192, left + start);
  });

test("a drop whose lines sit 32 beats off its start keeps its own lines", () => {
  const rows = [
    ...before,
    [160, "phrase"],
    [224, "phrase"],
    [288, "phrase", "estimated"],
    [352, "break"],
    ...after,
  ];
  assert.equal(lands(rows, 140), 160);
  assert.equal(lands(rows, 170), 224);
  assert.equal(lands(rows, 230), 288);
});
test("too close to a line, the next one is used", () => {
  const rows = [...before, [192, "phrase"], [256, "break"], ...after];
  assert.equal(lands(rows, 190.9), 192);
  assert.equal(lands(rows, 191.1), 256);
  assert.equal(lands([...before, [192, "phrase"]], 127.1), 192);
});
test("both drops together beat a landing one phrase before the other drop", () => {
  const rows = [
    [0, "intro"],
    [64, "build"],
    [128, "drop"],
    [256, "break"],
    [320, "drop"],
  ];
  assert.equal(lands(rows, 18), 128);
  // The drop ends 64 beats before the next one.
  assert.equal(lands(rows, 235), 320);
  // This intro only reaches the earlier spots.
  const next = [
    [0, "intro"],
    [64, "drop"],
  ];
  assert.equal(lands(rows, 18, { next }), 64);
  assert.equal(lands(rows, 235, { next }), 256);
});
test("the last phrase of a drop ends where the drop does", () => {
  const rows = [...before, [192, "phrase"], [256, "break"], ...after];
  for (const pos of [195, 230, 250]) assert.equal(lands(rows, pos), 256);
  // The half line is the only one left inside the drop.
  assert.equal(
    lands([...before, [160, "phrase"], [192, "break"], ...after], 130),
    160,
  );
  // A drop that comes back after a short break wins over the break.
  const short = [...before, [192, "break"], [224, "drop"]];
  assert.equal(lands(short, 170), 224);
  // Nothing follows when the drop runs to the end of the file.
  assert.equal(
    lands([...before, [192, "phrase"]], 200, { length: 256 }),
    undefined,
  );
});
test("before a drop, wait for it or line up phrases when it is out of reach", () => {
  const rows = [
    [0, "intro"],
    [64, "phrase"],
    [128, "phrase"],
    [192, "drop"],
    [256, "break"],
    [320, "phrase", "estimated"],
    [384, "phrase", "estimated"],
    [448, "phrase", "estimated"],
    [512, "drop"],
  ];
  assert.equal(lands(rows, 10), 64);
  assert.equal(lands(rows, 100), 192);
  assert.equal(lands(rows, 180), 192);
  assert.equal(lands(rows, 260), 320);
  assert.equal(lands(rows, 440), 512);
});
test("a master in a break gives way to another deck inside its drop", () => {
  const a = track("a", [[0, "break"]], 576, 100),
    ref = track("c", [...before, [192, "phrase"], [256, "break"]], 576, 170),
    b = track("b", incoming, 320);
  const result = choosePhrase(
    [a.deck, ref.deck, b.deck],
    [a.song, ref.song, b.song],
    2,
    0,
    174,
    48000,
    [],
    "one",
  );
  assert.equal(result.side, 1);
  assert.equal(Math.round(result.at / step), 192);
});
test("a short intro also counts back from the end of a drop", () => {
  const rows = [
    [0, "drop"],
    [64, "phrase"],
    [128, "break"],
  ];
  const next = [
    [0, "intro"],
    [32, "drop"],
  ];
  assert.equal(lands(rows, 78, { next }), 96);
  assert.equal(
    lands(
      [
        [0, "intro"],
        [128, "break"],
      ],
      100,
      { next: incoming },
    ),
    undefined,
  );
});
test("an intro that ends just short of the line takes the half line, not 16 beats", () => {
  const rows = [...before, [192, "phrase"], [256, "phrase"], [320, "break"]];
  const next = [
    [0, "intro"],
    [48, "drop"],
  ];
  assert.equal(lands(rows, 141, { next }), 160);
  assert.equal(lands(rows, 157, { next }), 192);
});
test("a deck nobody hears is no reference while another one is on Master", () => {
  const rows = [...before, [192, "phrase"], [256, "break"]];
  const a = track("a", rows, 576, 150),
    quiet = track("c", rows, 576, 182),
    b = track("b", incoming, 320);
  const open = { trim: 1, fader: 1, assign: 0 };
  Object.assign(a.deck, open);
  Object.assign(quiet.deck, open, { fader: 0 });
  const board = {
    cross: 0,
    master: 1,
    decks: [a.deck, quiet.deck, { ...b.deck, ...open }],
  };
  const side = () =>
    choosePhrase(
      leadingDecks(board, 2),
      [a.song, quiet.song, b.song],
      2,
      0,
      174,
      48000,
      [],
      "one",
    )?.side;
  assert.equal(side(), 0);
  a.song.phrases = [];
  assert.equal(side(), undefined);
  board.master = 0;
  assert.equal(side(), 1);
});
test("a paused load names its reason", () => {
  const a = track("a", before, 576, 100),
    b = track("b", incoming, 320);
  const why = (ref, d, song = b.song) =>
    noMatch({ ...a.deck, ...ref }, { ...b.deck, ...d }, song);
  assert.equal(why({}, { has_grid: false }), "No beat grid");
  assert.equal(why({ has_grid: false }, {}), "No beat grid");
  assert.equal(why({}, {}, { phrases: [] }), "No drop marked");
  assert.equal(why({ loop_out: 9 }, {}), "The playing track is in a loop");
  assert.equal(why({}, {}), "No matching phrase in range");
});
test("a track counted at half the tempo lands at its own speed", () => {
  // In beats of 174 the drop is 28 away: 14 beats of the 87 BPM track.
  for (const [lead, own] of [
    [174, 87],
    [87, 174],
  ]) {
    const a = deck(100, 128, lead),
      b = deck(0, 64, own),
      count = own / lead;
    const songs = [a, b].map((d) => ({
      id: d.id,
      phrases: [
        { at: 0, kind: "phrase", origin: "detected" },
        { at: d.marks.drop, kind: "drop", origin: "imported" },
      ],
    }));
    const result = choosePhrase([a, b], songs, 1, 0, lead, 48000, [], "one");
    assert.equal(result.at, a.marks.drop);
    assert.ok(Math.abs(result.targetAt - b.marks.drop) < 1e-3);
    const beats = (result.destination * own) / 2880000;
    assert.ok(Math.abs(beats - (64 - 28 * count)) < 1e-6);
    // A drop on an odd beat of the faster track is met there, not beside it.
    const odd = [a, b].map((d) => ({ ...d, marks: { ...d.marks } }));
    const fast = odd[own > lead ? 1 : 0];
    fast.marks.drop += 2880000 / 174;
    const met = choosePhrase(
      odd,
      odd.map((d, i) => ({
        ...songs[i],
        phrases: [{ ...songs[i].phrases[1], at: d.marks.drop }],
      })),
      1,
      0,
      lead,
      48000,
      [],
      "one",
    );
    assert.equal(met.at, odd[0].marks.drop);
    assert.ok(Math.abs(met.targetAt - odd[1].marks.drop) < 1e-3);
    // Once it follows and plays, the other decks can land on it as well.
    const c = { ...b, sync: true, leader: 0, playing: true };
    c.doubling = Math.log2(count);
    c.pos = (50 * count * 2880000) / own;
    a.pos = (50 * 2880000) / lead;
    assert.ok(compatibleClock([a, c], 1, 0, lead, 48000));
    c.pos += (0.2 * 2880000) / own;
    assert.ok(!compatibleClock([a, c], 1, 0, lead, 48000));
  }
});

import { ending, lastEntry } from "../src/drop-align.ts";
// `left` beats of the playing track remain. The incoming intro is too short
// for its drop to reach a line, or it has no drop at all.
const lastBars = (left, song, start = "one", more = {}) => {
  const open = { trim: 1, fader: 1, assign: 0 };
  const a = { ...deck(512 - left), ...open },
    b = { ...deck(0, 0), ...open, ...more };
  const board = { cross: 0, master: 1, decks: [a, b] };
  const last = ending(board, 1, 48000);
  return {
    last,
    phrase: choosePhrase(
      [a, b],
      [timeline(a), song],
      1,
      0,
      120,
      48000,
      [],
      start,
    ),
    entry:
      last &&
      lastEntry(
        [a, b],
        [timeline(a), song],
        1,
        0,
        last.side,
        120,
        48000,
        start,
      ),
  };
};
test("with no phrase left, a load comes in on the next bar of the track that ends", () => {
  const song = { phrases: [marker(32), marker(96, "drop")] };
  const { last, phrase, entry } = lastBars(18.5, song);
  assert.equal(phrase, undefined);
  assert.deepEqual(last, { side: 0, left: 9.25 });
  // Bar line 496 is 2.5 beats on. The usual start, beat 32, lands on it.
  assert.equal(entry.at, 496 * beat);
  assert.equal(entry.targetAt, 32 * beat);
  assert.equal(entry.destination, 29.5 * beat);
  // With no drop marked, the usual start is its cue.
  const none = lastBars(18.5, { phrases: [marker(0)] });
  assert.equal(none.phrase, undefined);
  // Nothing comes before the first bar, so the second one meets the line.
  assert.equal(none.entry.targetAt, 4 * beat);
  assert.equal(none.entry.destination, 1.5 * beat);
});
test("after the last bar line, a load comes in on the next beat", () => {
  const { entry } = lastBars(3.5, { phrases: [marker(0)] });
  assert.equal(entry.at, 510 * beat);
  assert.equal(entry.targetAt, 4 * beat);
  assert.equal(entry.destination, 2.5 * beat);
  // Less than one beat of music is too late.
  assert.equal(lastBars(0.8, { phrases: [marker(0)] }).entry, undefined);
});
test("a half-time load comes in on the bar with its own count", () => {
  const b = deck(0, 0, 60);
  const { entry } = lastBars(18.5, { phrases: [] }, "one", {
    marks: b.marks,
  });
  assert.equal(entry.at, 496 * beat);
  assert.equal(entry.targetAt, 4 * 48000);
  assert.equal(entry.destination, 4 * 48000 - 2.5 * beat);
});
test("a load without a beat grid is never lined up", () => {
  const { last, entry } = lastBars(18.5, { has_grid: false, phrases: [] });
  assert.equal(entry, undefined);
  assert.equal(noMatch({}, {}, { has_grid: false }, last), "No beat grid");
});
test("only the last deck people hear counts as ending", () => {
  const open = { trim: 1, fader: 1, assign: 0 };
  const at = (left, part) => ({ ...deck(512 - left), ...open, ...part });
  const last = (decks, line, part) =>
    ending(
      { cross: 0, master: 1, decks: [...decks, deck()], ...part },
      decks.length,
      48000,
      line,
    );
  assert.deepEqual(last([at(16), at(20)]), { side: 1, left: 10 });
  // Nobody hears the second one.
  assert.deepEqual(last([at(16), at(200, { fader: 0 })]), { side: 0, left: 8 });
  // The music goes on, or there is none.
  assert.equal(last([at(16), at(200)]), undefined);
  assert.equal(last([at(64)]), undefined);
  assert.equal(last([at(16, { loop_in: 1, loop_out: 2 })]), undefined);
  assert.equal(last([at(16)], undefined, { master: 0 }), undefined);
  assert.equal(
    last([at(16), { ...open, playing: false }], (i) => i === 1),
    undefined,
  );
  // At +100% the same music lasts half as long.
  assert.equal(last([at(16, { pitch: 100 })]).left, 4);
});
test("a load that stays paused names the time left", () => {
  const drop = { phrases: [marker(64, "drop")] };
  const say = (left, song) =>
    noMatch(deck(100), deck(), song, left && { side: 0, left });
  assert.equal(say(8.1, drop), "Deck 1 ends in 8 s");
  assert.equal(say(8.1, { phrases: [] }), "Deck 1 ends in 8 s");
  assert.equal(say(0.3, drop), "Deck 1 ends in 1 s");
  assert.equal(say(undefined, drop), "No matching phrase in range");
  assert.equal(say(undefined, { phrases: [] }), "No drop marked");
});

import { nextPhrase } from "../src/drop-align.ts";
// The first drop marker sits 8 beats in. Lines come every 64 beats.
const early = (ahead, song, part) => {
  const a = { ...deck(192 - ahead, 128), ...part };
  const run = (beats) => [
    [{ ...a, pos: a.pos + beats * beat }, deck(0, 8)],
    [
      { phrases: [marker(0), marker(64), marker(128, "drop"), marker(192)] },
      song ?? { phrases: [marker(0), marker(8, "drop")] },
    ],
    1,
    0,
    120,
    48000,
    [],
    "one",
  ];
  return { now: choosePhrase(...run(0)), wait: nextPhrase(...run(0)), run };
};
test("a drop soon after the start waits for the next phrase line", () => {
  for (const ahead of [21, 11]) {
    const { now, wait, run } = early(ahead);
    assert.equal(now, undefined);
    // Half a second is a beat.
    assert.ok(Math.abs(wait - (ahead - 8) / 2) < 0.02, String(wait));
    assert.equal(choosePhrase(...run(wait * 2 - 0.1)), undefined);
    const pair = choosePhrase(...run(wait * 2));
    assert.equal(pair.at, 192 * beat);
    assert.equal(pair.targetAt, 8 * beat);
    assert.ok(pair.destination >= 0 && pair.destination < 0.1 * beat);
  }
});
test("a drop on the first beats gives way to the next drop", () => {
  const { now } = early(21, {
    phrases: [marker(1, "drop"), marker(65, "drop")],
  });
  assert.equal(now.at, 192 * beat);
  assert.equal(now.targetAt, 65 * beat);
  assert.equal(now.destination, 44 * beat);
});
test("a load does not wait for a line that never fits", () => {
  // No drop, a loop on the playing track, or no line left.
  assert.equal(early(21, { phrases: [marker(0)] }).wait, undefined);
  assert.equal(
    early(21, undefined, { loop_in: 1, loop_out: 2 }).wait,
    undefined,
  );
  const end = lastBars(18.5, { phrases: [marker(8, "drop")] });
  assert.equal(end.phrase, undefined);
  assert.equal(end.entry.at, 496 * beat);
  const a = deck(512 - 18.5),
    song = { phrases: [marker(8, "drop")] };
  assert.equal(
    nextPhrase(
      [a, deck(0, 8)],
      [timeline(a), song],
      1,
      0,
      120,
      48000,
      [],
      "one",
    ),
    undefined,
  );
});
