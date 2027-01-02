import test from "node:test";
import assert from "node:assert/strict";
import {
  onePerTrack,
  setEntries,
  selectedEntries,
  sustainedMix,
  trackKey,
} from "../src/set-entries.ts";
import { SessionLoads } from "../src/session-loads.ts";
import {
  initialSet,
  markSet,
  previewFullRecording,
  readSets,
  saveSet,
} from "../src/set-history.ts";
import { labelSet } from "../src/session-label.ts";

const hz = 48000;
const span = (id, start, end, side = 0, bars) => ({
  id,
  start: start * hz,
  end: end * hz,
  side,
  bars,
});
const full = { start: 0, end: 7200 * hz };
const ids = (rows) => rows.map((row) => row.id);

test("A stray Performance interval previews the whole mix without rewriting a deliberate clip", () => {
  const mix = Array.from({ length: 15 }, (_, i) =>
    span(String(i), i * 90, i * 90 + 92, i % 2, 50),
  );
  const tiny = {
    mode: "Performance",
    frames: 1400 * hz,
    start: 400 * hz,
    end: 404 * hz,
    edge: 30,
    accepted: [],
  };
  assert.equal(previewFullRecording(tiny, mix), true);
  assert.equal(previewFullRecording({ ...tiny, automatic: true }, mix), true);
  assert.equal(previewFullRecording({ ...tiny, automatic: false }, mix), false);
  assert.equal(previewFullRecording({ ...tiny, verified: [4] }, mix), false);
  assert.equal(previewFullRecording({ ...tiny, accepted: ["a"] }, mix), false);
  assert.equal(previewFullRecording({ ...tiny, mode: "Practice" }, mix), false);
  assert.equal(previewFullRecording(tiny, mix.slice(0, 2)), false);
  assert.equal(previewFullRecording({ ...tiny, end: 1200 * hz }, mix), false);
});
test("Count musical bars on Master, including Sync and a partial trim", () => {
  const passages = [
    span("fast", 0, 1.33, 0, 1),
    span("slow", 2, 4.1, 1, 0.9),
    span("legacy", 5, 7),
    span("short", 8, 9.99),
  ];
  const rows = setEntries(passages, full);
  assert.deepEqual(ids(selectedEntries(rows, 1)), ["fast", "legacy"]);
  assert.equal(selectedEntries(rows, 0).length, 4);
  const trimmed = setEntries(passages, { start: hz, end: 6 * hz });
  assert.equal(selectedEntries(trimmed, 1).length, 0);
  assert.equal(trimmed.at(-1).bars, 0.5);
});

test("Two seconds between cuts is allowed but never counts as music", () => {
  const passages = [
    span("one", 0, 1),
    span("two", 0.5, 4, 1),
    span("one", 3, 4),
    span("one", 6.1, 8.2),
    span("other", 8.2, 8.4),
    span("one", 8.5, 11),
  ];
  const rows = setEntries(passages, full);
  assert.deepEqual(rows[0].indices, [0, 2]);
  assert.equal(rows[0].bars, 1);
  assert.equal(rows[0].frames, 2 * hz);
  assert.deepEqual(ids(selectedEntries(rows, 1)), ["one", "two", "one", "one"]);
  assert.deepEqual(ids(selectedEntries(rows, 1, [1, 3])), ["two", "one"]);
});

test("A set lists a track once, where it was first really played", () => {
  const rows = setEntries(
    [
      span("tease", 0, 0.5),
      span("a", 10, 60, 1),
      span("tease", 70, 120),
      span("a", 130, 180, 1),
      span("copy", 190, 240, 2),
    ],
    full,
  );
  const names = { copy: { artist: "Nova ", title: "TIDE" } };
  names.a = { artist: "nova", title: "Tide" };
  const counted = new Set(selectedEntries(rows, 1));
  const tracks = onePerTrack(
    rows,
    (id) => trackKey(id, names[id]),
    (row) => counted.has(row),
  );
  assert.deepEqual(
    tracks.map(({ first, plays }) => [
      first.id,
      first.start / hz,
      plays.length,
    ]),
    [
      ["a", 10, 3],
      ["tease", 70, 2],
    ],
  );
  const hidden = { title: "Private track", artist: "Someone", masked: true };
  assert.equal(trackKey("x", hidden), "x");
  assert.equal(trackKey("y", { title: "Untagged", artist: " " }), "y");
});

test("Only sustained mixes are suggested without inflating duration for overlaps or gaps", () => {
  const likely = (parts) => sustainedMix(setEntries(parts, full));
  assert.equal(
    likely([
      span("a", 0, 195),
      span("b", 170, 365),
      span("c", 340, 541),
      span("d", 528, 720),
    ]),
    true,
  );
  assert.equal(
    likely([
      span("a", 0, 190),
      span("b", 184, 350),
      span("c", 381, 530),
      span("d", 525, 800),
    ]),
    false,
  );
  assert.equal(
    likely([0, 1, 2, 3].map((i) => span(String(i), 0, 300, i))),
    false,
  );
  assert.equal(
    likely(
      Array.from({ length: 400 }, (_, i) =>
        span(String(Math.floor(i / 100)), i * 4, i * 4 + 2),
      ),
    ),
    false,
  );
});

test("Confirmation keeps explicit inclusions and omissions across practice and set changes", () => {
  const db = {
    getItem() {
      return this.data ?? null;
    },
    setItem(_, v) {
      this.data = v;
    },
  };
  const take = {
    name: "take-1000-aaaa",
    info: {
      frames: 800 * hz,
      started: 1234,
      replay: true,
      wav: true,
      actor: "solo",
    },
    passages: [
      span("a", 0, 200),
      span("b", 200, 400),
      span("c", 400, 500),
      span("d", 500, 776),
      span("quick", 777, 777.5),
    ],
  };
  labelSet(db, take, "Practice", true);
  const [auto] = readSets(db);
  assert.equal(auto.set, "possible");
  markSet(take.name, true, db);
  assert.deepEqual(readSets(db)[0], {
    ...auto,
    mode: "Performance",
    set: true,
  });
  assert.equal(auto.verified, undefined);
  const draft = {
    ...initialSet(take, []),
    automatic: false,
    mode: "Performance",
    verified: [0, 1, 2, 4],
  };
  saveSet(take.name, draft, [], db, take.passages);
  for (const mode of ["Practice", "Performance"]) {
    labelSet(db, take, mode);
    const [updated] = readSets(db);
    assert.equal(updated.mode, mode);
    assert.deepEqual(updated.tracks, ["a", "b", "c", "quick"]);
    assert.deepEqual(updated.verified, draft.verified);
  }
  assert.throws(
    () =>
      saveSet(take.name, { ...draft, end: 400 * hz }, [], db, take.passages),
    /Review the tracklist/,
  );
  assert.equal(readSets(db).length, 1);
});

test("Sessions log loads, including silent and repeated ones, independently of recording and set qualification", () => {
  const log = new SessionLoads();
  const a = { id: "one", length: hz * 20, rev: 1, playing: false, starts: 0 };
  const b = { ...a, id: "two", playing: true, starts: 1 };
  assert.deepEqual(log.observe([a, b], "solo").ids, ["one", "two"]);
  assert.equal(log.observe([{ ...a, pos: 99 }, b], "solo"), undefined);
  assert.deepEqual(log.observe([a, b], "solo", "first").takes, ["first"]);
  assert.equal(log.observe([a, b], "solo", "first"), undefined);
  const reload = { ...a, rev: 2 };
  assert.deepEqual(log.observe([reload, b], "solo", "first").ids, [
    "one",
    "two",
    "one",
  ]);
  log.finish([reload, b], "first");
  const next = log.observe([reload, b], "solo", "first");
  assert.deepEqual(next.ids, ["two"]);
  assert.deepEqual(next.takes, []);
  assert.deepEqual(log.observe([reload, b], "solo", "second").takes, [
    "second",
  ]);
  assert.deepEqual(
    log.observe([{ ...reload, playing: true, starts: 1 }, b], "solo", "second")
      .ids,
    ["two", "one"],
  );
  log.finish([a], "second");
  assert.equal(log.observe([a], "solo"), undefined);
  assert.equal(log.observe([a], "host"), undefined);
  assert.deepEqual(log.observe([reload], "host").ids, ["one"]);
});
