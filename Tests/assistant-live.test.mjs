import assert from "node:assert/strict";
import { test } from "node:test";
import { draftMoves, describeMoves } from "../src/assistant/automation.ts";
import {
  matchPitch,
  chooseMoment,
  checkHandoff,
  crossfade,
  closing,
} from "../src/assistant/mix-plan.ts";
import { dig, editCrate, SetLog } from "../src/assistant/live-queue.ts";
import { offer, acceptPick, pickRequest } from "../src/assistant/supervise.ts";
import {
  permission,
  automatic,
  readable,
} from "../src/assistant/permissions.ts";
import { Directory, visible } from "../src/assistant/library.ts";
import { Changes } from "../src/assistant/events.ts";

const hz = 48000;
function deck(id, bpm = 120) {
  return {
    id,
    rev: 5,
    starts: 2,
    has_grid: true,
    marks: { bpm, grid: hz / 4, drop: 60 * hz, cue: 0 },
    length: hz * 300,
    pos: 20 * hz,
    fader: id === "a" ? 1 : 0,
    low: 1,
    mid: 1,
    high: 1,
    trim: 1,
    playing: true,
    range: 8,
  };
}
function library() {
  const songs = Array.from({ length: 100 }, (_, i) => ({
    ...deck("row" + i, 174),
    title: "Track " + i,
    artist: i % 6 === 0 ? "Example act" : "Practice " + i,
    tagged: true,
    key: "1A",
    path: "not-in-context",
    phrases: [{ kind: "drop", origin: "manual", at: hz * 60 }],
  }));
  songs[2].recordingId = songs[0].id;
  songs[4].unavailable = "missing";
  const playlist = {
    key: "session",
    name: "Exercises",
    ids: songs.map((s) => s.id),
  };
  const index = visible({
    lib: {
      songs,
      catalog: { playlists: [playlist], private_tracks: [songs[3].id] },
    },
    rows: new Map(songs.map((s) => [s.id, s])),
    lists: new Map([[playlist.key, playlist]]),
  });
  const dir = new Directory(() => index);
  return { dir, songs, playlist: dir.playlists.show(playlist.key) };
}
test("schedule different ramps on a shared bar grid, edit later moves without touching a running fade", () => {
  const data = [deck("a"), deck("b")],
    read = (i) => data[i];
  const base = draftMoves(
    {
      action: "set",
      referenceDeck: 1,
      moves: [
        { deck: 1, control: "fader", to: 0, startBar: 12, endBar: 16 },
        { deck: 2, control: "fader", to: 1, afterBars: 1, bars: 4 },
        { deck: 2, control: "low", to: 0, startAt: 26, endAt: 29 },
      ],
    },
    read,
  );
  const { moves } = describeMoves(base);
  assert.equal(moves[0].startAt, 22.25);
  assert.equal(moves[0].endAt, 30.25);
  assert.equal(moves[1].startAt, moves[0].startAt);
  assert.equal(moves[2].endAt, 29);
  const more = draftMoves(
    {
      action: "add",
      moves: [{ deck: 2, control: "low", to: 1, startAt: 30, bars: 2 }],
    },
    read,
    base,
  );
  assert.equal(more.steps[3].from, 0);
  data[0].pos = 23 * hz;
  data[0].fader = 0.91;
  data[1].fader = 0.09;
  const edited = draftMoves(
    {
      action: "update",
      position: 3,
      moves: [{ deck: 2, control: "low", to: 0.4, startAt: 27, bars: 1 }],
    },
    read,
    more,
  );
  assert.equal(edited.steps[3].from, 0.4);
  assert.equal(more.steps[3].from, 0);
  assert.equal(edited.steps[0].from, 1);
  const last = draftMoves({ action: "remove", position: 3 }, read, edited);
  assert.equal(last.steps[2].from, 1);
  assert.throws(
    () => draftMoves({ action: "remove", position: 1 }, read, last),
    /started/,
  );
  assert.throws(
    () =>
      draftMoves(
        {
          action: "add",
          moves: [{ deck: 1, control: "fader", to: 0.3, startAt: 25, bars: 2 }],
        },
        read,
        last,
      ),
    /overlap/,
  );
  data[1].rev++;
  assert.throws(
    () => draftMoves({ action: "remove", position: 3 }, read, last),
    /changed/,
  );
});
test("native time plans refuse ill-formed, ambiguous, past, overlapping and unbounded inputs", () => {
  const ref = deck("a"),
    row = { deck: 1, control: "low", startAt: 22, endAt: 23, to: 0.5 };
  for (const bad of [
    { startAt: 2 },
    { endAt: 300 },
    { to: 3 },
    { to: NaN },
    { endBar: 12 },
    { from: 0 },
    { control: "master" },
    { startBar: 1 },
    { deck: 0 },
    { startAt: 50 },
    { afterBars: 20 },
    { bars: 1 },
    { extra: "z" },
  ]) {
    assert.throws(() =>
      draftMoves(
        { action: "set", referenceDeck: 1, moves: [{ ...row, ...bad }] },
        () => ref,
      ),
    );
  }
  assert.throws(
    () =>
      draftMoves(
        { action: "set", referenceDeck: 1, moves: [row, row] },
        () => ref,
      ),
    /overlap/,
  );
  assert.throws(
    () =>
      draftMoves({ action: "set", referenceDeck: 1, moves: [row] }, () => ({
        ...ref,
        playing: false,
      })),
    /playing/,
  );
});
test("a saved upcoming pair wins, and both deck faders and the bass handoff share one source clock", () => {
  const a = { deck: deck("a"), speed: 1.05 },
    b = { deck: { ...deck("b"), low: 0 }, speed: 1.05 };
  const style = { bars: 8, transition: "bass_swap" };
  const pair = { source: 125, target: 85 };
  const m = chooseMoment(
    a,
    b,
    100,
    { mixMarks: [{ source: 114, target: 25, targetOffMaster: true }, pair] },
    style,
  );
  assert.equal(m.reason, "Saved mix marks");
  assert.equal(m.source, 125 * hz);
  assert.equal(m.target, 85 * hz);
  assert.equal(
    chooseMoment(a, b, 100, { mixMarks: [pair] }, { ...style, pair }).reason,
    "Saved mix marks",
  );
  assert.equal(
    chooseMoment(a, b, 100, { dropSuggestion: pair }, { ...style, pair })
      .reason,
    "Paired drops",
  );
  assert.equal(
    chooseMoment(
      a,
      { deck: deck("x", 145), speed: 1 },
      100,
      { dropSuggestion: pair },
      { ...style, pair },
    ).reason,
    "Short blend",
  );
  assert.ok(m.alignAfter + 4 * hz <= m.begin);
  const draft = crossfade(0, a.deck, 1, b.deck, m);
  assert.equal(draft.steps.length, 4);
  checkHandoff(draft, 0, 1, m);
  const [out, into, ...eq] = draft.steps;
  const gap = [
    { ...out, end: m.source - hz * 3 },
    { ...out, from: 0, to: 1, start: m.source - hz, end: m.source },
    { ...out, start: m.source, end: m.end },
    { ...into, start: m.source },
    ...eq,
  ];
  assert.throws(
    () => checkHandoff({ ...draft, steps: gap }, 0, 1, m),
    /audible/,
  );
  assert.throws(
    () =>
      checkHandoff(
        {
          ...draft,
          steps: [...draft.steps, { ...into, deck: { ...into.deck, side: 3 } }],
        },
        0,
        1,
        m,
      ),
    /two decks/,
  );
  assert.deepEqual(
    draft.steps.map((r) => [r.start / hz, r.end / hz]),
    [
      [117, 133],
      [117, 133],
      [124, 126],
      [124, 126],
    ],
  );
  assert.equal(closing(0, a, 10).steps[0].end / hz, 30.5);
  const late = chooseMoment(
    a,
    b,
    100,
    {
      mixMarks: [
        { source: 8, target: 4 },
        { source: 100, target: 299 },
      ],
    },
    style,
  );
  assert.equal(late.reason, "Phrase alignment");
  const brief = { deck: { ...deck("b"), length: 32 * hz }, speed: 1 };
  const blend = chooseMoment(
    { ...a, speed: 1 },
    brief,
    22,
    {},
    { ...style, bars: 32 },
  );
  assert.equal((blend.end - blend.begin) / hz, 2);
  assert.ok(blend.target > 0 && blend.target < 12 * hz);
  assert.equal((late.source / hz - 60) % 32, 0);
  assert.equal(matchPitch(174, deck("b", 87)), 0);
  assert.ok(Math.abs(matchPitch(174, deck("b", 170)) - 2.35294) < 0.001);
  assert.equal(matchPitch(174, deck("b", 120)), 0);
  assert.equal(
    chooseMoment(a, { deck: deck("x", 140), speed: 1 }, 90, {}, style)
      .transition,
    "blend",
  );
});
test("an hour crate skips unavailable, private, previously played and duplicate copies, and supports live requests", () => {
  const { dir, playlist, songs } = library();
  const data = { groups: [], played: new Set([songs[6].id]) };
  const crate = dig(dir, { theme: "Example act", minutes: 60 }, data);
  assert.ok(crate.queue.length >= 45);
  assert.ok(
    !crate.queue.some((p) => [3, 4, 6].some((i) => songs[i].id === p.id)),
  );
  songs[8].meta = { TotalTime: "8" };
  const ordered = dig(dir, { playlist, minutes: 60 }, data);
  assert.equal(ordered.queue.length, 96);
  assert.ok(!ordered.queue.some((p) => p.id === songs[8].id));
  const first = ordered.queue[0];
  const moved = editCrate(
    dir,
    { action: "move", from: 1, to: 3 },
    ordered,
    new Set(),
    0,
  );
  assert.equal(moved.queue[2].id, first.id);
  assert.equal(ordered.queue[0].id, first.id);
  const shorter = editCrate(
    dir,
    { action: "remove", position: 3 },
    moved,
    new Set(),
    0,
  );
  const add = { action: "insert", tracks: [dir.describe(songs[0]).id] };
  assert.throws(
    () => editCrate(dir, add, shorter, new Set([songs[0].id]), 0),
    /new playable/,
  );
  const plus = editCrate(dir, add, shorter, new Set(), 0);
  assert.equal(plus.queue[0].id, first.id);
  assert.equal(plus.queue[0].fixed, true);
  assert.equal(
    editCrate(dir, { action: "steer", intent: "Warm up" }, plus, new Set(), 0)
      .intent,
    "Warm up",
  );
});
test("live decisions are restricted to an offered mix and current safe metadata, even after long play", () => {
  const { dir, songs } = library();
  const taste = {
    groups: [
      [
        { id: songs[0].id, at: hz * 100 },
        { id: songs[1].id, at: hz * 44 },
      ],
    ],
  };
  const crate = dig(
    dir,
    { tracks: songs.slice(1, 2).map((s) => dir.describe(s).id) },
    taste,
    songs[0],
  );
  const choices = offer(dir, crate, songs[0], 70 * hz, taste);
  const log = new SetLog();
  log.update(0, [songs[0], songs[2]]);
  log.update(80 * hz, []);
  log.update(100 * hz, [songs[0]]);
  log.update(110 * hz, []);
  assert.equal(log.size, 1);
  assert.equal(log.recent(dir)[0].visits, 2);
  assert.equal(log.recent(dir)[0].heardSeconds, 90);
  for (let i = 1; i <= 3500; i++) log.update((110 + i) * hz, [songs[i % 100]]);
  assert.equal(log.elapsed, 3610);
  const req = pickRequest(dir, crate, log, {}, 70 * hz, [], choices);
  assert.ok(req.context.length < 6000);
  assert.ok(!req.context.includes("not-in-context"));
  assert.deepEqual(req.clips, []);
  assert.equal(JSON.parse(req.context).progress.last.length <= 6, true);
  const args = {
    track: choices[0].id,
    sourceAt: 100,
    targetAt: 44,
    why: "Known pairing",
  };
  const pick = acceptPick({ tool: "live_pick", args }, choices, crate);
  assert.equal(pick.pair.source, 100);
  assert.ok(pick.why.includes("174 BPM"));
  assert.ok(!pick.why.includes(args.why));
  for (const bad of [
    { tool: "control", args },
    { tool: "live_pick", args: { ...args, targetAt: 47 } },
    { tool: "live_pick", args: { ...args, track: "unknown" } },
    { tool: "live_pick", args: { ...args, approve: true } },
  ])
    assert.throws(() => acceptPick(bad, choices, crate));
});
test("Live always needs activation, read-only can inspect it, and heartbeats do not consume chat observations", () => {
  assert.equal(
    automatic("auto", "live", { action: "start" }, "activate"),
    false,
  );
  assert.equal(automatic("auto", "live", { action: "start" }, "live"), false);
  assert.equal(automatic("auto", "schedule", { action: "add" }, "live"), true);
  assert.equal(readable("live", { action: "status" }), true);
  assert.equal(readable("live", { action: "history" }), true);
  assert.equal(readable("schedule", { action: "list" }), true);
  assert.equal(readable("live", { action: "start" }), false);
  assert.equal(permission("live"), "ask");
  const changes = new Changes();
  const scene = {
    decks: [{}],
    room: "solo",
    auto: false,
    lists: new Map(),
    settings: "",
  };
  changes.observe(scene);
  changes.observe({ ...scene, decks: [{ id: "one", master: true }] });
  const rev = changes.revision;
  assert.equal(changes.take().length, 2);
  assert.equal(changes.since(0).length, 2);
  assert.deepEqual(changes.since(rev), []);
});

test("set history splits seeks, counts a double once and shows only the latest four passages", () => {
  const { dir, songs } = library();
  const log = new SetLog();
  const record = (t, at) =>
    log.update(t * hz, [songs[0], songs[2]], new Map([[songs[2].id, at * hz]]));
  record(0, 20);
  record(4, 24);
  record(5, 35);
  record(10, 40);
  record(11, 23);
  record(15, 27);
  const track = dir.describe(songs[0]).id;
  const entry = () => log.history(dir, { track }).rows[0];
  assert.deepEqual(entry().sourceRanges, [
    [20, 24],
    [35, 40],
    [23, 27],
  ]);
  assert.equal(entry().heardSeconds, 15);
  log.update(16 * hz, []);
  record(20, 2);
  record(22, 4);
  record(23, 18);
  assert.equal(entry().visits, 2);
  assert.equal(entry().heardSeconds, 19);
  assert.deepEqual(entry().sourceRanges, [
    [35, 40],
    [23, 27],
    [2, 4],
    [18, 18],
  ]);
  assert.equal(log.history(dir, { offset: 1 }).rows.length, 0);
  assert.equal(log.history(dir, { track: dir.describe(songs[1]).id }).total, 0);
});

test("editing a single target preserves every frame of an eight-bar handoff at 174 BPM", () => {
  const decks = [deck("a", 174), deck("b", 174)];
  const read = (side) => decks[side];
  for (const d of decks) d.marks.grid = 0;
  const base = draftMoves(
    {
      action: "set",
      referenceDeck: 1,
      moves: [
        { deck: 1, control: "fader", startBar: 36, endBar: 44, to: 0 },
        { deck: 2, control: "fader", startBar: 36, bars: 8, to: 0.9 },
        { deck: 2, control: "fader", startBar: 44, bars: 3, to: 1 },
      ],
    },
    read,
  );
  assert.equal(base.steps[0].end, base.steps[1].end);
  assert.equal(base.steps[1].end, base.steps[2].start);
  const { startAt, endAt } = describeMoves(base).moves[1];
  assert.equal(Math.round(startAt * hz), base.steps[1].start);
  assert.equal(Math.round(endAt * hz), base.steps[1].end);
  for (const timing of [
    {},
    { startAt, endAt },
    { startAt: 48.2759, endAt: 59.3104 },
  ]) {
    const after = draftMoves(
      { action: "update", position: 2, moves: [{ ...timing, to: 0.8 }] },
      read,
      base,
    );
    assert.deepEqual(after.steps, [
      base.steps[0],
      { ...base.steps[1], to: 0.8 },
      { ...base.steps[2], from: 0.8 },
    ]);
  }
  for (let t = 17; t <= 170; t++) {
    const run = draftMoves(
      {
        action: "set",
        referenceDeck: 1,
        moves: [
          { deck: 1, control: "low", startBar: t, bars: 7, to: 0 },
          { deck: 1, control: "low", startBar: t + 7, endBar: t + 8, to: 1 },
        ],
      },
      read,
    );
    assert.equal(run.steps[0].end, run.steps[1].start);
  }
  decks[1].rev++;
  assert.throws(
    () =>
      draftMoves(
        { action: "update", position: 2, moves: [{ to: 0.9 }] },
        read,
        base,
      ),
    /changed/,
  );
});
