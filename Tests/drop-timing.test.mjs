import test from "node:test";
import assert from "node:assert/strict";
import {
  dropPairs,
  dropBeats,
  rememberDrops,
  knownDrops,
  timingKey,
} from "../src/drop-timing.ts";
import { rank, recommend } from "../src/mix-marks.ts";
import { listeningHistory } from "../src/set-history.ts";
import { upcomingDrops } from "../src/discovery.ts";
import { landmarks, smartSnap } from "../src/smart-snap.ts";

const beat = 24000;
test("changing the grid invalidates saved delays and reanalysis can clear them", () => {
  const song = track("cached", 8);
  rememberDrops(song, song.phrases);
  assert.deepEqual(knownDrops().get(timingKey(song)), [
    { start: beat * 12, beats: 8 },
  ]);
  assert.equal(
    knownDrops().has(
      timingKey({ ...song, marks: { ...song.marks, grid: 50 } }),
    ),
    false,
  );
  const corrected = track("cached", 6.5);
  rememberDrops(corrected, corrected.phrases);
  assert.deepEqual(knownDrops().get(timingKey(song)), [
    { start: beat * 12, beats: 6.5 },
  ]);
  rememberDrops(song, []);
  assert.equal(knownDrops().has(timingKey(song)), false);
});
const track = (id, delay) => ({
  id,
  artist: "",
  key: "4A",
  marks: { bpm: 120, grid: 0, cue: 0, drop: 0 },
  phrases: [
    {
      kind: "drop",
      origin: "detected",
      at: beat * 12,
      bass_at: beat * (12 + delay),
    },
  ],
});
test("delayed drops use track beats including fractional and shifted tempos", () => {
  const a = track("a", 6.5);
  assert.equal(dropBeats(beat * 12, beat * 18.5, 120), 6.5);
  assert.equal(dropPairs(a)[0].beats, 6.5);
  assert.equal(dropPairs({ ...a, marks: { bpm: 60 } })[0].beats, 3.25);
  assert.deepEqual(dropPairs(track("b", 0)), []);
  assert.deepEqual(dropPairs(track("b", -1)), []);
});
test("only the resolved timeline supplies drop offsets", () => {
  const a = track("a", 8);
  a.mine = {
    cues: [
      { key: "d", name: "Drop", at: beat * 12 },
      { key: "b", name: "Bass", at: beat * 18.5 },
    ],
  };
  assert.equal(dropPairs(a)[0].beats, 8);
  a.phrases = [{ at: 0, kind: "drop", origin: "manual", bass_at: beat * 6.5 }];
  a.mine.hidden = ["x"];
  a.source = { cues: [{ key: "x", name: "Bass", at: beat * 17 }] };
  assert.deepEqual(
    dropPairs(a).map((p) => p.beats),
    [6.5],
  );
});
test("recommendations prefer matching drop offsets without overriding a marked partner", () => {
  const rows = [track("other", 4), track("same", 8), track("saved", 6.5)];
  const ranked = rank(
    rows,
    ["a"],
    "4A",
    120,
    "",
    [
      [
        { id: "a", at: 1 },
        { id: "saved", at: 2 },
      ],
    ],
    (s) => s.key,
    [8],
    new Map(),
  );
  assert.deepEqual(
    ranked.map((s) => s.id),
    ["saved", "same", "other"],
  );
});
test("snap favors matching delayed drops and respects click tolerance", () => {
  const a = track("a", 8),
    b = track("b", 8);
  b.phrases.unshift({
    kind: "drop",
    origin: "detected",
    at: beat * 11,
    bass_at: beat * 15,
  });
  const deck = (s) => ({ ...s, length: beat * 100, pos: beat * 4 });
  const lists = [a, b].map((s) => landmarks(deck(s), s, true));
  const go = (click) =>
    smartSnap(lists, deck(a), deck(b), 120, 120, 48000, click);
  assert.equal(go().reason, "Matching delayed drops");
  assert.equal(go().destination, beat * 4);
  assert.equal(go({ at: beat * 3, tolerance: 10 }).destination, beat * 3);
});
test("resolved empty lists supersede cached offsets, pending rows can use them", () => {
  const song = track("pending", 8);
  const previous = new Map([[timingKey(song), [{ beats: 8 }]]]);
  const ranked = (phrases) =>
    rank(
      [track("other", 4), { ...song, phrases }],
      ["a"],
      "4A",
      120,
      "",
      [],
      (s) => s.key,
      [8],
      previous,
    ).map((s) => s.id);
  assert.deepEqual(ranked(undefined), ["pending", "other"]);
  assert.deepEqual(ranked([]), ["other", "pending"]);
});
test("a remote snapshot cannot rewrite local offsets, and a grid correction retires old offsets", () => {
  const song = track("different-grid", 8);
  rememberDrops(song, song.phrases);
  rememberDrops({ ...song, phraseReadOnly: true }, []);
  assert.deepEqual(knownDrops().get(timingKey(song)), [
    { start: beat * 12, beats: 8 },
  ]);
  rememberDrops({ ...song, marks: { ...song.marks, grid: 55 } }, []);
  assert.equal(knownDrops().has(timingKey(song)), false);
});

test("Discover matches the next delayed drop on a playing non-master deck, with specific history", () => {
  const master = track("a", 8);
  const partner = track("b", 6.5);
  const decks = [master, partner].map((s) => ({
    id: s.id,
    marks: s.marks,
    playing: true,
    length: beat * 200,
    pos: beat * 2,
  }));
  const source = () => upcomingDrops(decks, [master, partner]);
  const history = listeningHistory([
    { mode: "Performance", pairs: [["a", "match"]] },
    { mode: "Practice", pairs: [["b", "match"]] },
  ]);
  const picks = (discover = true) =>
    recommend(
      [track("plain", 0), track("match", 6.5)],
      ["a", "b"],
      "4A",
      120,
      "",
      [],
      (s) => s.key,
      [8],
      new Map(),
      new Set(),
      "",
      [["a", "match"]],
      { discover, history, drops: source() },
    );
  assert.equal(picks().rows[0].id, "match");
  assert.equal(picks().badges.get("match"), "delayed");
  assert.deepEqual(picks().dropMatches.get("match"), {
    deck: 2,
    source: beat * 12,
    candidate: beat * 12,
    beats: 6.5,
    history: "practice",
  });
  assert.equal(picks(false).dropMatches.size, 0);
  decks[1].pos = beat * 13;
  assert.equal(picks().dropMatches.size, 0);
  assert.equal(picks().rows[0].id, "plain");
  decks[1].pos = 0;
  decks[1].playing = false;
  assert.equal(picks().dropMatches.size, 0);
  decks[0].playing = false;
  assert.equal(picks().dropMatches.size, 1);
});
test("Discover uses corrected cached positions for unloaded candidates and rejects stale, estimated or out-of-tempo matches", () => {
  const s = track("candidate", 8);
  rememberDrops(s, s.phrases);
  const source = track("loaded", 8);
  const drops = upcomingDrops(
    [
      {
        id: source.id,
        marks: source.marks,
        length: beat * 60,
        playing: true,
        pos: 0,
      },
    ],
    [source],
  );
  const picks = (candidate) =>
    recommend(
      [candidate],
      ["loaded"],
      "4A",
      120,
      "",
      [],
      (s) => s.key,
      [],
      undefined,
      undefined,
      "",
      [],
      { discover: true, history: listeningHistory([]), drops },
    ).dropMatches.get(s.id);
  const pending = { ...s, phrases: undefined };
  assert.equal(picks(pending).candidate, beat * 12);
  rememberDrops(s, [{ ...s.phrases[0], at: beat * 24, bass_at: beat * 32 }]);
  assert.equal(picks(pending).candidate, beat * 24);
  assert.equal(
    picks({ ...pending, marks: { ...s.marks, grid: 100 } }),
    undefined,
  );
  assert.equal(picks({ ...pending, remote: true }), undefined);
  assert.equal(picks({ ...pending, phrases: [] }), undefined);
  assert.equal(
    picks({ ...s, phrases: [{ ...s.phrases[0], origin: "estimated" }] }),
    undefined,
  );
  assert.equal(
    picks({
      ...s,
      marks: { ...s.marks, bpm: 160 },
      phrases: [{ ...s.phrases[0], bass_at: beat * 18 }],
    }),
    undefined,
  );
});

test("Discover compares alternative drops by pair history without counting the same delay twice", () => {
  const first = track("a", 8),
    second = track("b", 6.5);
  const candidate = track("uses-both", 8);
  candidate.phrases.push({
    kind: "drop",
    origin: "manual",
    at: beat * 100,
    bass_at: beat * 106.5,
  });
  const decks = [first, second].map((s) => ({
    id: s.id,
    marks: s.marks,
    playing: true,
    length: beat * 300,
    pos: 0,
  }));
  const drops = upcomingDrops(decks, [first, second]);
  const choose = (history) =>
    recommend(
      [candidate],
      ["a", "b"],
      "4A",
      120,
      "",
      [],
      (s) => s.key,
      [],
      new Map(),
      undefined,
      "",
      [],
      { discover: true, drops, history: listeningHistory(history) },
    ).dropMatches.get(candidate.id);
  const live = { mode: "Performance", pairs: [["a", candidate.id]] };
  const practice = { mode: "Practice", pairs: [["b", candidate.id]] };
  assert.equal(choose([]).history, "unknown");
  assert.equal(choose([live]).history, "new");
  assert.equal(choose([live]).candidate, beat * 100);
  assert.equal(choose([live, practice]).history, "practice");
  assert.equal(
    choose([live, practice, { ...practice, mode: "Performance" }]).history,
    "live",
  );
  assert.equal(
    choose([live, practice, { ...practice, mode: "Performance" }]).candidate,
    beat * 12,
  );
});

test("legacy delay caches can suggest an offset without making up a timestamp", async () => {
  const old = track("old", 8);
  const db = new Map([
    [
      "selecta-drop-offsets-v2",
      JSON.stringify([[timingKey(old) + "/3/0", [8]]]),
    ],
  ]);
  const previous = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (key) => db.get(key),
      setItem: (key, value) => db.set(key, value),
      removeItem: (key) => db.delete(key),
    },
  });
  try {
    const cache = await import("../src/drop-timing.ts?migration");
    assert.deepEqual(cache.knownDrops().get(timingKey(old)), [{ beats: 8 }]);
    cache.rememberDrops(old, old.phrases);
    assert.ok(!db.has("selecta-drop-offsets-v2"));
    const reloaded = await import("../src/drop-timing.ts?reloaded");
    assert.deepEqual(reloaded.knownDrops().get(timingKey(old)), [
      { beats: 8, start: beat * 12 },
    ]);
  } finally {
    if (previous) Object.defineProperty(globalThis, "localStorage", previous);
    else delete globalThis.localStorage;
  }
});
