// What the desk side of a planned transition keeps and compares. The planner
// has its own tests, and Tests/assistant-transition-view.mjs runs it all.
import assert from "node:assert/strict";
import { test } from "node:test";

const slots = new Map();
globalThis.localStorage = {
  getItem: (key) => slots.get(key) ?? null,
  setItem(key, value) {
    if (slots.full) throw Error("Quota");
    slots.set(key, value);
  },
  removeItem: (key) => slots.delete(key),
};
const { describeMoves, draftMoves, eventCount, follow, matchesDeck, waiting } =
  await import("../src/assistant/automation.ts");
const { adjustments, asDrawn, edited, progress, readShape, resolve } =
  await import("../src/assistant/transition.ts");
const { findPlan, removePlan, savedPlans, savePlan } =
  await import("../src/assistant/transition-store.ts");
const { automatic, readable } = await import("../src/assistant/permissions.ts");
const { runTurn, exchange } = await import("../src/assistant/turn.ts");

const hz = 48000;
const bar = 2 * hz; // At 120 BPM.
function deck(id, rest = {}) {
  return {
    id,
    rev: 5,
    starts: 2,
    has_grid: true,
    marks: { bpm: 120, grid: 0, drop: 32 * bar, cue: 0 },
    length: 200 * bar,
    pos: 16 * bar,
    fader: 1,
    low: 1,
    mid: 1,
    high: 1,
    trim: 1,
    pitch: 0,
    range: 8,
    playing: false,
    sync: false,
    loop_in: 0,
    loop_out: 0,
    ...rest,
  };
}
const resolved = (args, decks) =>
  resolve(
    readShape(args, (track, side) => track ?? decks[side].id),
    (side) => ({ deck: decks[side], speed: 1 }),
  );
const move = (n, control, to, at, bars) => ({
  deck: n,
  control,
  to,
  bar: at,
  ...(bars && { bars }),
});
/** Two decks start together, a third joins at -4 and the first one leaves. */
function trio() {
  const decks = ["a", "b", "c"].map((id) => deck(id));
  const plan = resolved(
    {
      decks: [
        { deck: 1 },
        { deck: 2, leave: 8, low: 0 },
        { deck: 3, enter: -4, low: 0 },
      ],
      moves: [
        move(1, "low", 0, 0),
        move(2, "low", 1, 0),
        move(2, "fader", 0, 4, 4),
        move(3, "low", 1, 12),
      ],
    },
    decks,
  );
  return { decks, plan, read: (side) => decks[side] };
}
test("a plan starts with the levels it was drawn with, whatever plays by then", () => {
  const args = {
    decks: [{ deck: 1, leave: 8 }, { deck: 2 }],
    moves: [move(2, "fader", 1, -8, 8), move(1, "fader", 0, 0, 8)],
  };
  const decks = [
    deck("a", { playing: true, pos: 8 * bar, fader: 0.8 }),
    deck("b"),
  ];
  const read = (side) => ({ deck: decks[side], speed: 1 });
  const shape = readShape(args, (track, side) => track ?? decks[side].id);
  const levels = (plan) => plan.lanes.map((l) => l.from.fader);
  const joining = resolve(shape, read);
  assert.deepEqual(levels(joining), [0.8, 0]);
  decks[0] = { ...decks[0], playing: false };
  const drawn = asDrawn(shape, joining);
  const launched = resolve(drawn, read);
  assert.equal(launched.draft.launch.length, 2);
  assert.deepEqual(levels(launched), [0.8, 0]);
  assert.deepEqual(
    readShape(drawn, (track) => track),
    drawn,
    "It can be saved",
  );
});

function start(d) {
  d.playing = true;
  d.starts++;
}

test("a plan follows the starts it made, and only those", () => {
  const { decks, plan, read } = trio();
  const { draft } = plan;
  assert.equal(follow(draft, read), draft, "Nothing has happened yet");
  start(decks[0]);
  start(decks[1]);
  let now = follow(draft, read);
  assert.deepEqual(now.launch, []);
  assert.ok(matchesDeck(now.reference, decks[0]));
  assert.ok(
    now.steps
      .filter((s) => s.deck.side < 2)
      .every((s) => matchesDeck(s.deck, decks[s.deck.side])),
  );
  assert.equal(now.cues.length, 2);
  assert.equal(follow(now, read), now, "Each start counts once");
  // The first plan is a new object. The one that was approved stays as it was.
  assert.equal(draft.launch.length, 2);

  decks[0].pos = 29 * bar;
  start(decks[2]);
  now = follow(now, read);
  assert.deepEqual(
    now.cues.map((c) => c.action),
    ["stop"],
  );
  assert.ok(matchesDeck(now.steps.at(-1).deck, decks[2]));
  // A second start is the DJ's.
  start(decks[2]);
  assert.ok(!matchesDeck(follow(now, read).steps.at(-1).deck, decks[2]));
  assert.ok(
    !matchesDeck(
      follow(draft, (side) => ({ ...decks[side], starts: 9 })).reference,
      decks[0],
    ),
  );
});

test("a deck that has left or is done belongs to the DJ again", () => {
  const { decks, plan, read } = trio();
  decks.forEach(start);
  decks[0].pos = 41 * bar;
  const now = follow(plan.draft, read);
  assert.deepEqual(now.cues, []);
  // The desk only gets what is left. The drawing keeps the rest.
  const sent = waiting(now, decks[0].pos).steps;
  assert.ok(sent.length && sent.every((s) => s.deck.side !== 1));
  assert.deepEqual(edited(plan, now, read).lanes[1].moves.length, 2);
  // A finished move does not tie a deck that was ejected.
  decks[1] = deck("other");
  const mid = { deck: 1, control: "mid", to: 0.5, startBar: 60, bars: 2 };
  assert.ok(draftMoves({ action: "add", moves: [mid] }, read, now));
});

test("a level the DJ changed after a move was done is where the next one starts", () => {
  const { decks, plan, read } = trio();
  decks.forEach(start);
  decks[0].pos = 41 * bar;
  Object.assign(decks[1], { fader: 0.6, playing: false });
  const now = draftMoves(
    {
      action: "add",
      moves: [{ deck: 2, control: "fader", to: 0.3, startBar: 60, bars: 4 }],
    },
    read,
    follow(plan.draft, read),
  );
  const [step] = waiting(now, decks[0].pos).steps.filter(
    (s) => s.deck.side === 1,
  );
  assert.deepEqual([step.from, step.to], [0.6, 0.3]);
  // The desk refuses fields it doesn't know.
  assert.deepEqual(Object.keys(step).sort(), [
    "control",
    "deck",
    "end",
    "from",
    "start",
    "to",
  ]);
});

test("a move keeps its position when a deck leaves or another one goes", () => {
  const { decks, plan, read } = trio();
  decks.forEach(start);
  const list = (draft) =>
    describeMoves(draft).moves.map((m) => [m.position, m.deck, m.control]);
  const before = list(plan.draft);
  assert.deepEqual(before.at(-1), [4, 3, "low"]);
  decks[0].pos = 41 * bar;
  const now = follow(plan.draft, read);
  assert.deepEqual(list(now), before);
  const more = draftMoves(
    {
      action: "add",
      moves: [60, 64].map((startBar) => ({
        deck: 1,
        control: "mid",
        to: 0.5,
        startBar,
        bars: 1,
      })),
    },
    read,
    now,
  );
  const fewer = draftMoves({ action: "remove", position: 4 }, read, more);
  const last = draftMoves(
    { action: "update", position: 6, moves: [{ to: 0.2 }] },
    read,
    fewer,
  );
  assert.deepEqual(
    describeMoves(last)
      .moves.slice(-2)
      .map((m) => [m.position, m.to]),
    [
      [5, 0.5],
      [6, 0.2],
    ],
  );
  const drop = (position) => () =>
    draftMoves({ action: "remove", position }, read, last);
  assert.throws(drop(4), /No move has this position/);
  assert.throws(drop(1), /has started/);
});

test("edits on a running transition keep its starts and stops", () => {
  const { decks, plan, read } = trio();
  start(decks[0]);
  start(decks[1]);
  const now = follow(plan.draft, read);
  const mid = { deck: 1, control: "mid", to: 0.5, startBar: 41, bars: 2 };
  const more = draftMoves({ action: "add", moves: [mid] }, read, now);
  assert.deepEqual(more.cues, now.cues);
  assert.equal(eventCount(more), 7);
  const listed = describeMoves(more);
  assert.deepEqual(
    listed.cues.map((c) => [c.deck, c.action, c.at]),
    [
      [3, "start", 56],
      [2, "stop", 80],
    ],
  );
  // The panel draws the new move at its bar.
  const shown = edited(plan, more, read);
  assert.deepEqual(
    shown.lanes[0].moves.map((m) => [m.control, m.bar]),
    [
      ["low", 0],
      ["mid", 8],
    ],
  );
  assert.equal(shown.endsAtBar, plan.endsAtBar);
  const fewer = draftMoves({ action: "remove", position: 5 }, read, more);
  assert.deepEqual(fewer.cues, now.cues);
  assert.equal(edited(plan, fewer, read).lanes[0].moves.length, 1);
  // A new set of moves is a plan of its own.
  const own = draftMoves(
    { action: "set", referenceDeck: 1, moves: [mid] },
    read,
    now,
  );
  assert.equal(own.cues, undefined);
  // After the clock deck has stopped nothing can move.
  const last = { ...now, cues: [{ ...now.cues[1], deck: now.reference }] };
  assert.throws(
    () => draftMoves({ action: "add", moves: [mid] }, read, last),
    /Deck 1 stops at 80 s/,
  );
});

test("one line tells the bar and what comes next", () => {
  const { plan } = trio();
  const at = (n) => progress(plan, plan.zero + n * bar);
  assert.equal(at(-15.5), "Bar −16 · deck 3 in at −4");
  assert.equal(at(-3.9), "Bar −4 · bass to deck 2 at 0");
  assert.equal(at(1), "Bar 1 · deck 2 fader to 0 at 4");
  assert.equal(at(7.5), "Bar 7 · deck 2 out at 8");
  assert.equal(at(9), "Bar 9 · deck 3 bass to 1 at 12");
  assert.equal(at(12.03), "Bar 12 · last move");
});

test("cue a deck with only the changes it needs", () => {
  const to = { position: 1000, pitch: 0, fader: 0, low: 1, mid: 1, high: 1 };
  const ops = (s, d, speed = 1) =>
    adjustments({ ...to, ...s }, { deck: deck("a", d), speed }).map((c) => [
      c.op,
      c.value,
    ]);
  const there = { pos: 1000, fader: 0 };
  assert.deepEqual(ops({}, there), []);
  assert.deepEqual(ops({ pitch: 2 }, there, 1.02), []);
  assert.deepEqual(ops({ pitch: 2 }, { low: 0 }), [
    ["pitch", 2],
    ["fader", 0],
    ["low", 1],
    ["seek", 1000],
  ]);
  // Released from Tempo Sync, a deck holds that tempo until a reset.
  const synced = { ...there, sync: true };
  assert.deepEqual(ops({ pitch: -1 }, synced, 1.33), [
    ["sync", 0],
    ["reset_pitch", 0],
    ["pitch", -1],
  ]);
  assert.deepEqual(ops({}, synced, 0.92), [
    ["sync", 0],
    ["reset_pitch", 0],
  ]);
  assert.deepEqual(ops({ pitch: 3 }, synced, 1.03), [["sync", 0]]);
  assert.deepEqual(ops({}, { ...there, held_bpm: 123 }, 1.025), [
    ["reset_pitch", 0],
  ]);
  // A beat jump leaves a deck between two frames, behind its first move.
  for (const pos of [999.8, 1000.2])
    assert.deepEqual(ops({}, { ...there, pos }), [["seek", 1000]]);
});

test("saved plans survive by name, for each member, without damaged ones", () => {
  const plan = (name, track = "x") => ({
    name,
    lead: 8,
    decks: [
      { deck: 1, track, meet: "drop" },
      { deck: 2, track: "y", meet: 12.5, enter: -4, low: 0 },
    ],
    moves: [{ deck: 2, control: "low", to: 1, bar: 0, bars: 0.0625 }],
  });
  savePlan("me", plan("Rainy triple"));
  savePlan("me", plan("Other"));
  assert.deepEqual(savedPlans("me"), [plan("Other"), plan("Rainy triple")]);
  assert.deepEqual(savedPlans("someone"), []);
  savePlan("me", plan("rainy triple", "z"));
  assert.equal(savedPlans("me").length, 2);
  assert.equal(findPlan("me", " RAINY TRIPLE ").decks[0].track, "z");
  removePlan("me", "Rainy Triple");
  assert.deepEqual(
    savedPlans("me").map((p) => p.name),
    ["Other"],
  );
  const key = "selecta-transitions-v1:me";
  slots.set(
    key,
    JSON.stringify([
      null,
      plan(undefined),
      { ...plan("No track"), decks: [{ deck: 1 }] },
      { ...plan("Loud"), moves: [move(1, "fader", 7, 0)] },
      { ...plan("Extra"), run: "now" },
      plan("Good"),
    ]),
  );
  assert.deepEqual(savedPlans("me"), [plan("Good")]);
  for (const bad of ["{", '{"a":1}', "null"]) {
    slots.set(key, bad);
    assert.deepEqual(savedPlans("me"), []);
  }
  for (let i = 0; i < 60; i++) savePlan("me", plan("Plan " + i));
  assert.throws(() => savePlan("me", plan("One more")), /60 saved plans/);
  savePlan("me", plan("Plan 3", "new"));
  assert.equal(savedPlans("me").length, 60);
  slots.full = true;
  assert.throws(() => removePlan("me", "Plan 3"), /Storage is full/);
});

test("planning only reads, starting follows the control mode", () => {
  for (const action of ["plan", "show", "list"])
    assert.equal(readable("transition", { action }), true);
  for (const action of ["start", "save", "remove", undefined])
    assert.equal(readable("transition", { action }), false);
  const may = (mode, action, kind) =>
    automatic(mode, "transition", { action }, kind);
  assert.equal(may("auto", "start", "live"), true);
  assert.equal(may("auto", "save", "change"), true);
  assert.equal(may("auto", "remove", "delete"), false);
  for (const mode of ["ask", "off"])
    assert.equal(may(mode, "start", "live"), false);
});

test("the example the model reads is a sound plan", async () => {
  let context;
  await runTurn(
    {
      dir: { cards: () => [], read: () => ({}) },
      desk: () => ({}),
      step: async (request) => {
        context = JSON.parse(request.context);
        return { reply: "Yes", tracks: [] };
      },
      progress() {},
      signal: new AbortController().signal,
    },
    exchange("hello"),
    [],
    [],
  );
  const text = /Triple: (\{.+?\})\. Swap/.exec(context.tools.transition)[1];
  const args = JSON.parse(text.replace(/([{,])(\w+):/g, '$1"$2":'));
  assert.equal(args.action, "plan");
  delete args.action;
  const plan = resolved(
    args,
    ["a", "b", "c"].map((id) => deck(id)),
  );
  assert.equal(plan.draft.launch.length, 3);
  assert.equal(plan.draft.reference.side, 0);
  assert.equal(plan.notes.length, 1, plan.notes.join(" "));
  // The same words also bring two decks in under one that is playing.
  const live = ["a", "b", "c"].map((id) => deck(id));
  Object.assign(live[0], { playing: true, pos: 8 * bar });
  const joined = resolved(args, live);
  assert.deepEqual(
    joined.setup.map((s) => [s.fader, s.low]),
    [
      [1, 0],
      [0.8, 0],
    ],
  );
  assert.deepEqual(joined.notes, plan.notes);
});
