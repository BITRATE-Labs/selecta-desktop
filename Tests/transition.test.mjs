import assert from "node:assert/strict";
import { test } from "node:test";
import { Guidance } from "../src/assistant/input.ts";
import {
  barAt,
  describe,
  readShape,
  resolve,
} from "../src/assistant/transition.ts";

const hz = 48000;
const barsOf = (bpm, n) => Math.round((n * 240 * hz) / bpm);
/** A paused 174 BPM track with its drop 32 bars in and 128 bars after it. */
function source(id, { bpm = 174, drop = 32, after = 128, ...rest } = {}) {
  const { grid = 1234, phrases, tempo = bpm, ...deck } = rest;
  return {
    speed: tempo / bpm,
    drop: grid + barsOf(bpm, drop),
    phrases,
    deck: {
      id,
      rev: 3,
      starts: 1,
      has_grid: true,
      marks: { bpm, grid, drop: 0, cue: 0 },
      length: grid + barsOf(bpm, drop + after),
      pos: 0,
      fader: 0.5,
      low: 0.7,
      mid: 1,
      high: 1,
      trim: 1,
      pitch: 100 * (tempo / bpm - 1),
      range: 8,
      playing: false,
      loop_in: 0,
      loop_out: 0,
      ...deck,
    },
  };
}
/** Playing, `bars` before its drop, with everything up. */
function playing(id, bars, options = {}) {
  const s = source(id, options);
  const bar = barsOf(options.bpm ?? 174, 1);
  Object.assign(s.deck, {
    playing: true,
    pos: s.drop - bars * bar + 0.37,
    fader: 1,
    low: 1,
    ...options.now,
  });
  return s;
}
const identify = (track, side) => track ?? "on-" + side;
const shape = (a) => readShape(a, identify);
const plan = (a, decks, margin) =>
  resolve(shape(a), (side) => decks[side], margin);
const move = (deck, control, to, bar, bars) => ({
  deck,
  control,
  to,
  bar,
  ...(bars && { bars }),
});
const refused = (work, message) =>
  assert.throws(work, (e) => {
    assert.ok(e instanceof Guidance, String(e.stack));
    assert.match(e.message, message);
    assert.doesNotMatch(e.message, /undefined|NaN|Infinity/);
    return true;
  });

/** What the audio clock does with a plan. Gives each deck's position and
 * levels at any frame of the reference. It knows only the native request, the
 * decks and their setup. */
function perform({ draft, setup }, decks) {
  const side = draft.reference.side;
  const cued = new Map(setup.map((s) => [s.deck.side, s]));
  const speed = (i) => {
    return cued.has(i) ? 1 + cued.get(i).pitch / 100 : decks[i].speed;
  };
  const begin = cued.has(side) ? cued.get(side).position : decks[side].deck.pos;
  const used = new Set([side, ...cued.keys()]);
  for (const [i, d] of decks.entries()) if (d.deck.playing) used.add(i);
  for (const x of [...draft.steps, ...draft.cues]) used.add(x.deck.side);
  const starts = new Map();
  for (const i of used)
    if (!cued.has(i)) starts.set(i, { at: begin, pos: decks[i].deck.pos });
  for (const d of draft.launch)
    starts.set(d.side, { at: begin, pos: cued.get(d.side).position });
  const stops = new Map();
  for (const c of draft.cues) {
    const i = c.deck.side;
    if (c.action === "stop") stops.set(i, c.at);
    else {
      const pos = c.point - ((c.meets - c.at) / speed(side)) * speed(i);
      starts.set(i, { at: c.at, pos });
    }
  }
  const position = (i, at) => {
    const s = starts.get(i);
    return s.pos + ((at - s.at) / speed(side)) * speed(i);
  };
  const running = (i, at) =>
    starts.has(i) &&
    at >= starts.get(i).at &&
    at < (stops.get(i) ?? Infinity) &&
    position(i, at) < decks[i].deck.length;
  const level = (i, control, at) => {
    let value = (cued.get(i) ?? decks[i].deck)[control] ?? decks[i].deck.trim;
    for (const m of draft.steps) {
      if (m.deck.side !== i || m.control !== control || at <= m.start) continue;
      value =
        at >= m.end
          ? m.to
          : m.from + ((m.to - m.from) * (at - m.start)) / (m.end - m.start);
    }
    return value;
  };
  return { used: [...used], begin, starts, stops, position, running, level };
}
/** Everything the native side checks, and what a DJ would hear. */
function check(result, decks) {
  const { draft, setup } = result;
  const { reference, launch, cues, steps } = draft;
  const show = perform(result, decks);
  const clock = decks[reference.side].deck;
  const whole = (n) =>
    assert.ok(Number.isInteger(n) && !Object.is(n, -0) && n >= 0, String(n));
  assert.ok(steps.length <= 48 && cues.length <= 16);
  assert.ok(steps.length + cues.length + launch.length > 0);
  const joining = decks[reference.side].deck.playing;
  assert.equal(launch.length > 0, !joining);
  if (!joining) assert.ok(launch.some((d) => d.side === reference.side));

  const lanes = new Map();
  let before = 0;
  for (const s of steps) {
    [s.start, s.end].forEach(whole);
    assert.ok(s.start >= before && s.end > s.start && s.start >= show.begin);
    assert.ok(s.end < clock.length);
    before = s.start;
    const key = s.deck.side + s.control;
    const last = lanes.get(key);
    const setting = setup.find((x) => x.deck.side === s.deck.side);
    const now = setting ?? decks[s.deck.side].deck;
    assert.equal(s.from, last?.to ?? now[s.control] ?? 1);
    assert.ok(!last || last.end <= s.start);
    lanes.set(key, s);
  }
  before = 0;
  for (const [n, c] of cues.entries()) {
    whole(c.at);
    assert.ok(c.at >= before && c.at < clock.length);
    before = c.at;
    if (c.action === "start") {
      [c.point, c.meets].forEach(whole);
      assert.ok(c.meets >= c.at && c.point < decks[c.deck.side].deck.length);
    } else if (c.deck.side === reference.side)
      assert.equal(n, cues.length - 1, "The clock stops last");
  }
  for (const s of setup) {
    whole(s.position);
    assert.ok(s.position < decks[s.deck.side].deck.length);
  }
  for (const i of show.used) {
    const mine = [...steps, ...cues].filter((x) => x.deck.side === i);
    const last = Math.max(...mine.map((x) => x.end ?? x.at), show.begin);
    const at = show.position(i, last);
    assert.ok(at >= 0 && at < decks[i].deck.length, "Inside the music");
    assert.ok(show.position(i, show.starts.get(i).at) >= 0);
  }
  // Listen all the way through, at the plan's own corners and in between.
  const corners = [
    show.begin,
    ...steps.flatMap((s) => [s.start, s.end]),
    ...cues.map((c) => c.at),
  ].sort((a, b) => a - b);
  for (const [n, at] of corners.slice(0, -1).entries()) {
    const middle = (at + corners[n + 1]) / 2;
    if (corners[n + 1] - at < 2) continue;
    assert.ok(
      show.used.some(
        (i) => show.running(i, middle) && show.level(i, "fader", middle) > 0,
      ),
      "Silence at " + middle,
    );
  }
  return show;
}
/** Each deck reaches `points[side]` when the reference reaches bar 0. */
function together(result, decks, points) {
  const show = check(result, decks);
  for (const [side, point] of Object.entries(points)) {
    const off = show.position(Number(side), result.zero) - point;
    assert.ok(Math.abs(off) < 1, `Deck ${Number(side) + 1} is ${off} off`);
  }
  return show;
}
const drops = (decks) => decks.map((d) => d.drop);

test("a double starts on one frame and swaps the bass on the drop", () => {
  const decks = [source("a"), source("b", { grid: 90001 })];
  const result = plan(
    {
      decks: [
        { deck: 1, leave: 16 },
        { deck: 2, low: 0 },
      ],
      moves: [
        move(1, "low", 0, 0),
        move(2, "low", 1, 0),
        move(1, "fader", 0, 8, 8),
      ],
    },
    decks,
  );
  together(result, decks, drops(decks));
  const { draft, setup } = result;
  // Deck 1 stops at 16, the last event, so it can still carry the clock.
  assert.equal(draft.reference.side, 0);
  assert.deepEqual(
    draft.launch.map((d) => d.side),
    [0, 1],
  );
  assert.deepEqual(
    setup.map(({ position, fader, low }) => [position, fader, low]),
    [
      [decks[0].drop - barsOf(174, 16), 1, 1],
      [decks[1].drop - barsOf(174, 16), 1, 0],
    ],
  );
  assert.deepEqual(draft.launch[0], { side: 0, id: "a", rev: 3, starts: 1 });
  const swap = draft.steps.filter((s) => s.control === "low");
  assert.deepEqual(
    swap.map((s) => [s.start, s.end, s.from, s.to]),
    [
      [result.zero, result.zero + barsOf(174, 1 / 16), 1, 0],
      [result.zero, result.zero + barsOf(174, 1 / 16), 0, 1],
    ],
  );
  assert.deepEqual(draft.cues, [
    {
      deck: draft.reference,
      at: result.zero + barsOf(174, 16),
      action: "stop",
    },
  ]);
  assert.deepEqual([result.startsAtBar, result.endsAtBar], [-16, 16]);
  assert.deepEqual(result.notes, [
    "Left playing: deck 2 (fader 1, low 1, mid 1, high 1).",
  ]);
});

test("in a triple the short intro joins later and all three drops agree", () => {
  const decks = [
    source("a"),
    source("b", { bpm: 172, drop: 40, grid: 555 }),
    source("c", { drop: 9.3, grid: 77 }),
  ];
  const result = plan(
    {
      decks: [{ deck: 1 }, { deck: 2, low: 0 }, { deck: 3, low: 0 }],
      moves: [move(1, "low", 0, 0), move(3, "low", 1, 0)],
    },
    decks,
  );
  together(result, decks, drops(decks));
  assert.equal(result.draft.launch.length, 2);
  assert.ok(Math.abs(result.setup[1].pitch - (174 / 172 - 1) * 100) < 1e-9);
  assert.equal(result.setup[0].pitch, 0);
  const [cue] = result.draft.cues;
  assert.equal(cue.deck.side, 2);
  assert.equal(cue.point, Math.round(decks[2].drop));
  assert.equal(cue.meets, result.zero);
  assert.equal(cue.at, result.zero + barsOf(174, -9.25));
  assert.match(
    result.notes[0],
    /^Deck 3 enters at bar −9\.25, because its music does not reach back to bar −16\.$/,
  );
});

test("a track that begins exactly on a beat keeps that beat", () => {
  // Any place before the first sample would be refused by the desk.
  for (let bpm = 165; bpm < 184; bpm++) {
    const decks = [
      source("a"),
      source("b", { drop: 16, grid: 0 }),
      source("c", { bpm, drop: 8, grid: 0 }),
    ];
    const result = plan({ decks: [1, 2, 3].map((deck) => ({ deck })) }, decks);
    together(result, decks, drops(decks));
    assert.equal(result.draft.launch.length, 2);
    assert.equal(result.lanes[2].enter, -8);
    assert.equal(result.startsAtBar, -16);
  }
});

const blend = {
  decks: [{ deck: 1, leave: 16 }, { deck: 2 }],
  moves: [
    move(2, "fader", 1, -8, 8),
    move(2, "low", 0, -8),
    move(2, "low", 1, 0),
    move(1, "low", 0, 0),
    move(1, "fader", 0, 8, 8),
  ],
};
test("join a playing deck: enter muted, keep its levels and its place", () => {
  const decks = [playing("a", 24), source("b", { bpm: 170 })];
  const result = plan(blend, decks);
  together(result, decks, drops(decks));
  assert.deepEqual(result.draft.launch, []);
  assert.equal(result.setup.length, 1);
  assert.deepEqual(
    [result.setup[0].fader, result.setup[0].low, result.setup[0].mid],
    [0, 1, 1],
  );
  const [start, stop] = result.draft.cues;
  assert.deepEqual([start.action, start.deck.side], ["start", 1]);
  assert.equal(start.at, result.zero - barsOf(174, 16));
  assert.deepEqual([stop.action, stop.deck.side], ["stop", 0]);
  assert.ok(Math.abs(barAt(result, decks[0].deck.pos) + 24) < 0.001);
});

test("enter late when only the entry has passed, and offer a later point when a move has", () => {
  const at = (bars) => ({
    at: 1234 + barsOf(174, bars),
    kind: "phrase",
    origin: "manual",
  });
  const phrases = [at(16), at(32), at(48), at(64)];
  // 13 bars before the drop, four seconds are about three bars.
  const late = [playing("a", 13, { phrases }), source("b")];
  const result = plan(blend, late);
  together(result, late, drops(late));
  assert.equal(result.lanes[1].enter, -10);
  assert.match(result.notes[0], /Deck 2 enters at bar −10, because bar −16/);
  // With no time for the first move there is only a later point.
  const past = [playing("a", 9, { phrases }), source("b")];
  refused(() => plan(blend, past), /too late.*Use meet:66\.\d+ for deck 1\.$/);
  const text = (() => {
    try {
      plan(blend, past);
    } catch (e) {
      return e.message;
    }
  })();
  const meet = Number(/meet:([\d.]+)/.exec(text)[1]);
  const again = plan(
    { ...blend, decks: [{ deck: 1, meet, leave: 16 }, { deck: 2 }] },
    past,
  );
  assert.equal(again.zero, phrases[2].at);
  // After a load the runner asks with less time to spare.
  assert.ok(plan(blend, past, 0.5));
  // A deck without moves of its own never enters after the drop it is for.
  refused(
    () =>
      plan({ decks: [{ deck: 1 }, { deck: 2, fader: 1 }] }, [
        playing("a", 1),
        source("b"),
      ]),
    /too late/,
  );
});

/** The deck and second a refusal offers, put into the plan. */
function later(a, decks) {
  let text = "";
  try {
    plan(a, decks);
  } catch (e) {
    text = e.message;
  }
  const [, meet, deck] = /Use meet:([\d.]+) for deck (\d)\.$/.exec(text) ?? [];
  assert.ok(meet, "No later point in: " + text);
  return {
    ...a,
    decks: a.decks.map((d) =>
      d.deck === Number(deck) ? { ...d, meet: Number(meet) } : d,
    ),
  };
}
test("past the last marker the next bar line will do", () => {
  const decks = [playing("a", -10), source("b")];
  const offer = later(blend, decks);
  // The answer and the DJ's yes take a while.
  decks[0].deck.pos += 10 * hz;
  const result = plan(offer, decks);
  together(result, decks, { 1: decks[1].drop });
  const bars = (result.zero - decks[0].deck.marks.grid) / barsOf(174, 1);
  assert.ok(Math.abs(bars - Math.round(bars)) < 0.001, "On a bar line");
  assert.ok(result.startsAtBar - barAt(result, decks[0].deck.pos) < 9);
  // Near the end a closer point is better than none.
  const ending = [playing("a", -106), source("b")];
  const short = { ...blend, decks: [{ deck: 1 }, { deck: 2 }] };
  short.moves = [move(2, "fader", 1, -8, 8)];
  assert.ok(plan(later(short, ending), ending));
  refused(
    () => plan(blend, [playing("a", -100), source("b")]),
    /ends too soon.*another track\.$/,
  );
});

test("a plan may begin after bar 0 when its events are still ahead", () => {
  const decks = [playing("a", -2), source("b")];
  const fade = {
    decks: [{ deck: 1, leave: 32 }],
    moves: [move(1, "fader", 0, 16, 16)],
  };
  check(plan(fade, decks), decks);
  const bring = {
    decks: [{ deck: 1 }, { deck: 2, enter: 12 }],
    moves: [move(2, "fader", 1, 16, 4)],
  };
  const result = plan(bring, decks);
  together(result, decks, drops(decks));
  assert.equal(result.lanes[1].enter, 12);
  refused(() => plan(bring, [playing("a", -15), source("b")]), /too late/);
});

test("a third deck over two running ones hears about bar 0 first", () => {
  const decks = [playing("a", -60), source("b"), source("c")];
  Object.assign(decks[1].deck, { playing: true, pos: barsOf(174, 8) });
  const third = {
    decks: [{ deck: 1 }, { deck: 2 }, { deck: 3 }],
    moves: [move(3, "fader", 1, 0)],
  };
  const next = later(third, decks);
  refused(() => plan(next, decks), /Deck 2.*Use meet:\d[\d.]* for it/);
  // Before the first sample of deck 2 there is no point to offer.
  third.moves = [move(3, "fader", 1, 70)];
  third.decks[2].enter = 66;
  refused(
    () => plan(third, decks),
    /music begins after bar 0\. Choose a later meeting point on deck 1\.$/,
  );
});

test("a deck that would never be heard is refused by name", () => {
  const decks = [playing("a", 24), source("b"), source("c")];
  const three = {
    decks: [{ deck: 1, leave: 16 }, { deck: 2 }, { deck: 3, fader: 0.8 }],
    moves: [move(1, "fader", 0, 8, 8)],
  };
  refused(
    () => plan(three, decks),
    /^Deck 2 is never heard.*its fader at 0\. Give it a fader level/,
  );
  three.moves.push(move(2, "fader", 1, 20, 2));
  assert.ok(plan(three, decks));
});

test("a fade can't begin before a short intro lets the deck in", () => {
  const decks = [playing("a", 30), source("b", { drop: 4, grid: 0 })];
  const fade = (bar, bars) => ({
    decks: [{ deck: 1, leave: 8 }, { deck: 2 }],
    moves: [move(2, "fader", 1, bar, bars), move(1, "fader", 0, 0, 8)],
  });
  for (const bars of [16, 8])
    refused(
      () => plan(fade(-16, bars), decks),
      /deck 2 lets it enter at bar −4 at the earliest\. Begin its fader move/,
    );
  const result = plan(fade(-4, 4), decks);
  assert.equal(result.lanes[1].enter, -4);
  // Other early moves only set the deck up.
  const low = fade(-4, 4);
  low.moves.push(move(2, "low", 0, -16));
  assert.ok(plan(low, decks));
});

test("a later look never enters a deck before the place it was cued to", () => {
  const args = {
    decks: [{ deck: 1 }, { deck: 2, enter: 0 }],
    moves: [move(2, "fader", 1, 8)],
  };
  let moved = 0;
  for (let bars = 0.1; bars < 3; bars += 0.05) {
    const decks = [playing("a", bars), source("b")];
    const cued = plan(args, decks, 2);
    decks[0].deck.pos += 0.15 * hz;
    decks[1].deck.pos = cued.setup[0].position;
    const result = resolve(shape(args), (side) => decks[side], 1, cued);
    const [start] = result.draft.cues;
    assert.ok(start.point >= decks[1].deck.pos, `${bars} bars before`);
    if (plan(args, decks, 1).lanes[1].enter < cued.lanes[1].enter) moved++;
  }
  assert.ok(moved > 3, "The shorter margin alone would go back");
});

test("Tempo Sync stays on where the decks meet on a beat", () => {
  const free = (off, options) => {
    const decks = [playing("a", 24), source("b", options)];
    decks[0].deck.sync = true;
    decks[1].drop += off;
    return plan(blend, decks).unsync;
  };
  assert.deepEqual(free(0), []);
  assert.deepEqual(free(3 * barsOf(174, 0.25)), []);
  assert.deepEqual(free(7000), [0]);
  assert.deepEqual(free(-7000), [0]);
  // Every beat of a half-time deck is on one of the faster deck.
  assert.deepEqual(free(0, { bpm: 87 }), []);
  assert.deepEqual(free(barsOf(87, 0.125), { bpm: 87 }), []);
  assert.deepEqual(free(4000, { bpm: 87 }), [0]);
  const loose = [playing("a", 24), source("b")];
  loose[1].drop += 7000;
  assert.deepEqual(plan(blend, loose).unsync, []);
});

test("different tempos: pitch match, half and double time, and refusal", () => {
  for (const [bpm, ratio, mode] of [
    [87, 1, true],
    [88, 87 / 88, true],
    [178, 174 / 178, false],
  ]) {
    const decks = [source("a"), source("b", { bpm, drop: 32 })];
    const result = plan({ decks: [{ deck: 1 }, { deck: 2 }] }, decks);
    together(result, decks, drops(decks));
    assert.ok(Math.abs(1 + result.setup[1].pitch / 100 - ratio) < 1e-9);
    assert.equal(
      result.notes.some((n) => /half or double/.test(n)),
      mode,
    );
  }
  // The playing deck's fader is the tempo to match, not its file.
  const moved = [playing("a", 30, { tempo: 171 }), source("b")];
  const result = plan(blend, moved);
  together(result, moved, drops(moved));
  assert.ok(Math.abs(result.setup[0].pitch - (171 / 174 - 1) * 100) < 1e-9);
  assert.equal(result.bpm, 171);
  const pair = { decks: [{ deck: 1 }, { deck: 2 }] };
  refused(
    () => plan(pair, [source("a"), source("b", { bpm: 128 })]),
    /Deck 2 can't share a beat with deck 1\. Choose a track closer/,
  );
  refused(
    () =>
      plan(pair, [
        playing("a", 30),
        source("b", { bpm: 170, tempo_lock: true }),
      ]),
    /tempo sync and lock/,
  );
  // One locked deck sets the tempo for the others.
  const locked = [source("a"), source("b", { bpm: 170, tempo_lock: true })];
  const held = plan(pair, locked);
  assert.equal(held.draft.reference.side, 1);
  together(held, locked, drops(locked));
});

test("the clock runs on a deck that lasts, and says so when none does", () => {
  const short = source("a", { after: 10 });
  const decks = [short, source("b"), source("c", { drop: 4 })];
  const moves = [move(3, "low", 0, 0), move(3, "low", 1, 24)];
  const all = { decks: [{ deck: 1 }, { deck: 2 }, { deck: 3 }], moves };
  const result = plan(all, decks);
  assert.equal(result.draft.reference.side, 1);
  together(result, decks, drops(decks));
  refused(
    () =>
      plan(all, [
        source("a", { after: 10 }),
        source("b", { after: 12 }),
        source("c", { drop: 4 }),
      ]),
    /bar 24\.06\. Deck 2 gets furthest, to bar 11\.25/,
  );
  // A deck that is already playing wins, wherever it is in the list.
  const join = {
    decks: [{ deck: 2 }, { deck: 1 }],
    moves: [move(2, "fader", 1, 0)],
  };
  assert.equal(
    plan(join, [playing("a", 30), source("b")]).draft.reference.side,
    0,
  );
  refused(
    () =>
      plan(
        { ...join, moves: [move(2, "fader", 1, 0), move(2, "low", 0, 60)] },
        [playing("a", 30, { after: 20 }), source("b")],
      ),
    /Deck 1 gets furthest/,
  );
});

test("the clock deck stops last, unheard when it has faded out", () => {
  const swap = {
    decks: [
      { deck: 1, leave: 8 },
      { deck: 2, low: 0 },
    ],
    moves: [move(1, "fader", 0, 4, 4), move(2, "low", 1, 8)],
  };
  // The bass comes in as deck 1 leaves. That quick move ends just after it.
  const decks = [source("a"), source("b", { bpm: 172 })];
  const result = plan(swap, decks);
  together(result, decks, drops(decks));
  assert.equal(result.draft.reference.side, 0);
  assert.equal(result.bpm, 174);
  assert.equal(result.draft.cues.at(-1).at, result.draft.steps.at(-1).end);
  assert.equal(result.notes.length, 1);
  // Much later moves need the clock too, and that is worth a word.
  const long = [playing("a", 24), source("b")];
  const later = {
    decks: [{ deck: 1, leave: 8 }, { deck: 2 }],
    moves: [
      move(2, "fader", 1, -8, 8),
      move(1, "fader", 0, 0, 8),
      move(2, "mid", 0.5, 20, 4),
    ],
  };
  const joined = plan(later, long);
  check(joined, long);
  assert.equal(joined.lanes[0].leave, 24);
  assert.match(joined.notes[0], /Deck 1 runs on in silence to bar 24/);
  // Only the music can end too early.
  refused(
    () => plan(later, [playing("a", 24, { after: 20 }), source("b")]),
    /Deck 1 gets furthest, to bar 1\d/,
  );
});

test("one playing deck can be moved alone, but not a paused one", () => {
  const one = {
    decks: [{ deck: 1, leave: 8 }],
    moves: [move(1, "fader", 0, 0, 8)],
  };
  const decks = [playing("a", 20)];
  const result = plan(one, decks);
  check(result, decks);
  assert.deepEqual(result.setup, []);
  assert.equal(result.notes.at(-1), "No deck is left playing.");
  refused(() => plan(one, [source("a")]), /at least two decks/);
  refused(() => plan({ decks: [{ deck: 1 }] }, decks), /Add a move/);
});

test("two decks already playing keep their places", () => {
  const a = playing("a", 30),
    b = playing("b", 30);
  const third = { decks: [1, 2, 3].map((deck) => ({ deck })) };
  third.moves = [move(3, "fader", 1, 0)];
  const decks = [a, b, source("c")];
  together(plan(third, decks), decks, drops(decks));
  b.deck.pos += barsOf(174, 4);
  refused(() => plan(third, decks), /Use meet:[\d.]+ for it/);
  third.decks[1].meet = (b.drop + barsOf(174, 4)) / hz;
  together(plan(third, decks), decks, [
    a.drop,
    b.drop + barsOf(174, 4),
    decks[2].drop,
  ]);
});

test("meeting points in seconds find the exact line or the nearest beat", () => {
  const decks = [source("a"), source("b", { grid: 4321 })];
  const near = (n) => Math.round((n * 1e4) / hz) / 1e4;
  const at = 4321 + barsOf(174, 20);
  const with2 = (meet) =>
    plan({ decks: [{ deck: 1 }, { deck: 2, meet }] }, decks);
  together(with2(near(decks[1].drop)), decks, drops(decks));
  together(with2(near(at) + 0.05), decks, [decks[0].drop, at]);
  refused(() => with2(9000), /inside the track on deck 2/);
  refused(
    () =>
      plan({ decks: [{ deck: 1 }, { deck: 2 }] }, [
        decks[0],
        { ...decks[1], drop: undefined },
      ]),
    /Deck 2 has no drop/,
  );
});

test("a deck may enter on or after the drop", () => {
  const decks = [source("a"), source("b"), source("c", { bpm: 173 })];
  const result = plan(
    {
      decks: [{ deck: 1 }, { deck: 2, enter: 0 }, { deck: 3, enter: 8 }],
    },
    decks,
  );
  const show = check(result, decks);
  for (const [n, c] of result.draft.cues.entries()) {
    const i = c.deck.side;
    const ideal = decks[i].drop + n * barsOf(decks[i].deck.marks.bpm, 8);
    assert.ok(Math.abs(show.position(i, c.at) - ideal) <= 1);
  }
});

test("a deck that leaves on its bass swap leaves when the swap is done", () => {
  const args = (moves) => ({
    decks: [
      { deck: 1, leave: 0 },
      { deck: 2, track: "b", low: 0 },
    ],
    moves: [
      move(1, "fader", 0, -16, 16),
      move(2, "fader", 1, -16, 16),
      ...moves,
    ],
  });
  const decks = [playing("a", 24), source("b")];
  const t = plan(args([move(1, "low", 0, 0), move(2, "low", 1, 0)]), decks);
  const stop = t.draft.cues.find((c) => c.action === "stop");
  const own = t.draft.steps.filter((s) => s.deck.side === 0);
  assert.equal(stop.at, Math.max(...own.map((s) => s.end)));
  refused(() => plan(args([move(1, "low", 0, 0, 4)]), decks), /leave later/);
});
test("back to back moves never share a frame", () => {
  // 0.283 + 0.218 comes out just above the next bar and rounds up.
  const decks = ["a", "b"].map((id) => source(id, { bpm: 180, grid: 0 }));
  const result = plan(
    {
      decks: [1, 2].map((deck) => ({ deck, meet: 0 })),
      moves: [
        move(1, "low", 0, 0.2830859375, 0.21753125),
        move(1, "low", 1, 0.5006171875),
      ],
    },
    decks,
  );
  check(result, decks);
  assert.deepEqual([result.startsAtBar, result.setup[0].position], [0, 0]);
});

test("refuse arguments that can't be a plan", () => {
  const two = [{ deck: 1 }, { deck: 2 }];
  const bad = (a, message) =>
    refused(() => shape({ decks: two, ...a }), message);
  bad({ decks: [{ deck: 1 }, { deck: 1 }] }, /deck 1 only once/);
  bad({ decks: [1, 2, 3, 4, 5].map((deck) => ({ deck })) }, /1 and 4/);
  bad({ decks: [{ deck: 9 }] }, /1 and 8/);
  bad({ decks: [{ deck: 1, fader: 1.2 }] }, /fader on deck 1 between 0 and 1/);
  bad({ decks: [{ deck: 1, meet: "break" }] }, /number/);
  bad({ moves: [move(2, "low", 2.5, 0)] }, /low on deck 2 between 0 and 2/);
  bad({ moves: [move(2, "low", NaN, 0)] }, /low on deck 2/);
  bad({ moves: [move(3, "low", 1, 0)] }, /Deck 3 has a move but is not/);
  bad({ moves: [move(1, "pitch", 1, 0)] }, /fader, low, mid, high, trim/);
  bad({ moves: [{ ...move(1, "low", 1, 0), from: 0 }] }, /documented fields/);
  bad({ lead: 0 }, /1 and 128/);
  bad(
    { moves: [move(1, "low", 1, 2), move(1, "low", 0, 0, 4)] },
    /Two low moves on deck 1 overlap at bar 2\./,
  );
  bad(
    { moves: Array.from({ length: 49 }, (_, i) => move(1, "low", 1, i)) },
    /at most 48 moves/,
  );
  assert.ok(
    shape({
      decks: two,
      moves: [move(1, "low", 1, 0.1, 0.2), move(1, "low", 0, 0.3)],
    }),
  );
});

test("a saved plan reads back as itself, and damaged data does not", () => {
  const saved = shape({ name: " Three at once ", ...blend, lead: 8 });
  assert.equal(saved.name, "Three at once");
  assert.equal(saved.decks[0].track, "on-0");
  const back = JSON.parse(JSON.stringify(saved));
  assert.deepEqual(shape(back), saved);
  back.moves[0].bar = null;
  refused(() => shape(back), /number/);
});

test("refuse decks that can't be timed", () => {
  const two = { decks: [{ deck: 1 }, { deck: 2 }] };
  const second = (change) => () => {
    const b = source("b");
    Object.assign(b.deck, change);
    return plan(two, [source("a"), b]);
  };
  refused(second({ has_grid: false }), /Deck 2 has no beatgrid/);
  refused(second({ no_tempo: true }), /tempo on deck 2 is unknown/);
  refused(second({ loop_in: 5, loop_out: 500 }), /Exit the loop on deck 2/);
});

test("refuse plans that would go wrong on air", () => {
  const go = (a, message, decks = [source("a"), source("b")]) =>
    refused(() => plan(a, decks), message);
  const two = [{ deck: 1 }, { deck: 2 }];
  go(
    { decks: two, moves: [move(1, "low", 0, -20)] },
    /low move on deck 1 at bar −20 comes before the start at bar −16/,
  );
  go(
    { decks: [{ deck: 1, leave: 8 }, { deck: 2 }] },
    /Deck 1 is still up when it leaves at bar 8/,
  );
  go(
    {
      decks: [{ deck: 1, leave: 8 }, { deck: 2 }],
      moves: [move(1, "fader", 0, 6, 4)],
    },
    /Deck 1 leaves at bar 8, before its last move ends/,
  );
  go(
    { decks: [{ deck: 1, fader: 0, leave: -16 }, { deck: 2 }] },
    /leaves at bar −16, before it plays/,
  );
  go(
    { decks: two, moves: [move(2, "fader", 0, 8, 8)] },
    /music on deck 2 ends at bar 12, before its last event at bar 16/,
    [source("a"), source("b", { after: 12 })],
  );
  go(
    {
      decks: [{ deck: 1 }, { deck: 2, fader: 0 }],
      moves: [move(1, "fader", 0, 0, 4), move(2, "fader", 1, 4, 4)],
    },
    /Nothing is audible at bar 4/,
  );
  go({ decks: two.map((d) => ({ ...d, fader: 0 })) }, /Nothing is audible/);
  go(
    { decks: two, moves: [1, 2].map((n) => move(n, "trim", 0, 0)) },
    /Nothing is audible at bar 0\.06/,
  );
  // Leaving together with the faders up ends the plan, and so does a fade.
  const both = { decks: two.map((d) => ({ ...d, leave: 8 })) };
  assert.ok(plan(both, [source("a"), source("b")]));
  both.moves = [1, 2].map((n) => move(n, "fader", 0, 4, 4));
  assert.equal(
    plan(both, [source("a"), source("b")]).notes.at(-1),
    "No deck is left playing.",
  );
});

test("notes warn about bass and level, and tell what goes on", () => {
  const decks = [source("a"), source("b"), source("c")];
  const all = [1, 2, 3].map((deck) => ({ deck }));
  const { notes } = plan({ decks: all }, decks);
  assert.match(
    notes[0],
    /^Decks 1, 2 and 3 have full bass together from bar −16\. Swap/,
  );
  assert.match(
    notes[1],
    /^Decks 1, 2 and 3 are fully up at bar −16 with no trim/,
  );
  const quiet = plan(
    {
      decks: [{ deck: 1 }, { deck: 2, low: 0 }, { deck: 3, low: 0, enter: -2 }],
      moves: [move(2, "low", 1, 0), move(1, "low", 0, 2)],
    },
    decks,
  );
  assert.deepEqual(quiet.notes, [
    "Left playing: deck 1 (fader 1, low 0, mid 1, high 1); deck 2 (fader 1, low 1, mid 1, high 1); deck 3 (fader 1, low 0, mid 1, high 1).",
  ]);
  const kept = plan(
    { ...blend, decks: [{ deck: 1, fader: 0.4, leave: 16 }, { deck: 2 }] },
    [playing("a", 30), source("b")],
  );
  assert.match(kept.notes[0], /levels on deck 1 stay as they are/);
});

test("the description has plain bars, events in order and points to draw", () => {
  const text = describe(plan(blend, [playing("a", 24), source("b")]));
  assert.deepEqual(
    text.events.map((e) => [e.bar, e.deck, e.what]),
    [
      [-16, 2, "start"],
      [-8, 2, "fader to 1"],
      [-8, 2, "bass to 0"],
      [0, 1, "bass to 0"],
      [0, 2, "bass to 1"],
      [8, 1, "fader to 0"],
      [16, 1, "stop"],
    ],
  );
  const [one, two] = text.decks;
  assert.equal(one.alreadyPlaying, true);
  assert.equal(one.leavesAtBar, 16);
  assert.deepEqual(one.points.at(-1), { bar: 16, fader: 0, bass: 0 });
  assert.equal(two.entersAtBar, -16);
  assert.deepEqual(two.points[0], { bar: -16, fader: 0, bass: 1 });
  assert.deepEqual(
    two.points.map((p) => p.bar),
    [-16, -8, -7.94, 0, 0.06, 16],
  );
  assert.deepEqual([text.startsAtBar, text.endsAtBar], [-16, 16]);
});

/** A small repeatable generator, so a failure can be run again. */
function dice(seed) {
  const next = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const pick = (list) => list[Math.floor(next() * list.length)];
  return { next, pick, between: (a, b) => a + next() * (b - a) };
}
function randomDecks({ pick, between }, count, joining) {
  const tempo = between(168, 178);
  return Array.from({ length: count }, (_, i) => {
    const bpm = pick([1, 1, 1, 0.5]) * tempo * between(0.97, 1.03);
    const options = {
      bpm,
      grid: Math.round(between(0, 40000)),
      drop: pick([4, 8, 16, 24, 32, 33.25]),
      after: between(20, 90),
      tempo: bpm * between(0.98, 1.02),
    };
    if (i || !joining) return source("t" + i, options);
    const now = { fader: 1, low: pick([0, 1]), trim: between(0.5, 1.5) };
    return playing("t" + i, between(5, 30), { ...options, drop: 32, now });
  });
}
function randomPlan({ next, pick, between }, count) {
  const decks = Array.from({ length: count }, (_, i) => ({
    deck: i + 1,
    ...(next() < 0.3 && { enter: pick([-20, -8, -4.5, -1 / 3, 0, 4]) }),
    ...(next() < 0.3 && { leave: pick([8, 16, 20.5]) }),
    ...(next() < 0.5 && { fader: pick([0, 0.6, 1]) }),
    ...(next() < 0.5 && { low: pick([0, 1]) }),
  }));
  const moves = [];
  for (const { deck, leave } of decks) {
    for (const control of ["fader", "low", "trim"]) {
      let bar = between(-12, 4);
      while (next() < 0.5) {
        const bars = pick([undefined, 1 / 3, 1, 4, 8]);
        moves.push(move(deck, control, pick([0.2, 0.7, 1]), bar, bars));
        bar += (bars ?? 1 / 16) + pick([0, 0, 1.1]);
      }
      if (control === "fader" && leave && bar < leave - 1)
        moves.push(move(deck, control, 0, leave - 1, 1));
    }
  }
  moves.sort(() => next() - 0.5);
  return { decks, moves, lead: pick([1, 8, 16, 32]) };
}
test("whatever the plan, it is refused in words or it is sound", () => {
  const seen = { fine: 0, joined: 0, refused: new Set() };
  for (let seed = 1; seed <= 2000; seed++) {
    const roll = dice(seed);
    const count = roll.pick([2, 3, 4]),
      joining = roll.next() < 0.5;
    const decks = randomDecks(roll, count, joining);
    const input = randomPlan(roll, count);
    let result;
    try {
      result = plan(input, decks);
    } catch (e) {
      assert.ok(e instanceof Guidance, `Seed ${seed}: ${e.stack}`);
      assert.doesNotMatch(e.message, /undefined|NaN|Infinity/);
      seen.refused.add(e.message.replace(/[\d.−]+/g, "#"));
      continue;
    }
    try {
      const show = together(result, decks, {});
      const { side } = result.draft.reference;
      // Bar 0 agrees, for a deck that enters after it as well.
      for (const i of show.used) {
        const off = show.position(i, result.zero) - decks[i].drop;
        assert.ok(Math.abs(off) < 1.6, `Deck ${i + 1} is ${off} off`);
      }
      // Every event sounds within a sample of its bar in real time.
      const { speed } = decks[side];
      const step = result.draft.steps.map((s) => s.start);
      const bars = input.moves.map((m) => m.bar).sort((a, b) => a - b);
      bars.forEach((bar, n) => {
        const ideal =
          result.zero + (bar * 240 * hz) / decks[side].deck.marks.bpm;
        assert.ok(Math.abs(step[n] - Math.max(0, ideal)) / speed < 1.1);
      });
    } catch (e) {
      e.message = `Seed ${seed}: ${e.message}`;
      throw e;
    }
    seen.fine++;
    if (joining) seen.joined++;
  }
  assert.ok(seen.fine > 500 && seen.joined > 200, JSON.stringify(seen));
  assert.ok(seen.refused.size > 8);
});
