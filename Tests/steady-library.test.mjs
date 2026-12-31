import assert from "node:assert/strict";
import test from "node:test";
import { follow, isEmpty, sameQuestion, staying } from "../src/held-ranking.ts";
import { creditOf, withCredit } from "../src/display-credits.ts";
import {
  keepLayout,
  reconcilePlays,
  songLayout,
} from "../src/library-catalog.ts";
import { keepLibrary, sameValue } from "../src/same-library.ts";

const song = (id, more) => ({
  id,
  title: "Track " + id,
  artist: "Artist",
  key: "4A",
  path: id + ".wav",
  tagged: true,
  marks: { bpm: 174, grid: 0, cue: 0, drop: 0 },
  meta: { Genre: "Jungle" },
  ...more,
});
const library = (generation) => ({
  demos: [],
  root: "",
  qa: "",
  generation,
  songs: ["a", "b", "c"].map((id) => song(id)),
  catalog: {
    local: {},
    jumps: [],
    native_ids: { "rb:1": { id: "a", stamp: "1" } },
    playlists: [
      { key: "mine-1", name: "One", folder: [], ids: ["a"] },
      { key: "mine-2", name: "Two", folder: [], ids: ["b"] },
    ],
  },
  beatport: {
    tracks: [],
    lists: [],
    byId: new Map([["7", song("bp:7", { beatport: { id: "7" } })]]),
  },
});

test("content is compared, including maps, lengths and absent fields", () => {
  assert.ok(sameValue(library(1), library(1)));
  assert.ok(!sameValue({ a: undefined }, { b: undefined }));
  assert.ok(!sameValue([1], [1, 2]));
  assert.ok(!sameValue([], {}));
  assert.ok(!sameValue(new Map([["a", 1]]), new Map([["a", 2]])));
  assert.ok(!sameValue(new Map(), {}));
  assert.ok(!sameValue(null, {}));
});

test("another edition with the same contents is the same library", () => {
  const old = library(1);
  assert.equal(keepLibrary(old, library(2)), old);
});

test("the first read counts, even of an empty library", () => {
  const { generation, ...none } = { ...library(1), songs: [] };
  assert.equal(generation, 1);
  assert.equal(keepLibrary(none, { ...none, generation }).generation, 1);
});

test("one changed track or playlist leaves all the others alone", () => {
  const old = library(1),
    next = library(2);
  next.songs[1].marks.bpm = 175;
  next.catalog.playlists[0].ids.push("c");
  const kept = keepLibrary(old, next);
  assert.equal(kept.generation, 2);
  assert.notEqual(kept.songs, old.songs);
  assert.deepEqual(
    kept.songs.map((s, i) => s === old.songs[i]),
    [true, false, true],
  );
  assert.equal(kept.songs[1].marks.bpm, 175);
  assert.equal(kept.catalog.native_ids, old.catalog.native_ids);
  assert.equal(kept.beatport, old.beatport);
  assert.deepEqual(
    kept.catalog.playlists.map((l, i) => l === old.catalog.playlists[i]),
    [false, true],
  );
  // A track before them does not make the rest new.
  const longer = library(3);
  longer.songs.unshift(song("d"));
  const more = keepLibrary(old, longer);
  assert.deepEqual(more.songs.slice(1), old.songs);
  assert.ok(old.songs.every((s, i) => s === more.songs[i + 1]));
  // Fields that ended do not linger.
  const { beatport, ...without } = library(4);
  assert.ok(beatport);
  assert.ok(!("beatport" in keepLibrary(old, without)));
});

test("a cleaned name is a change, and the same one is not", () => {
  const old = library(1);
  const named = (title) => ({
    ...library(2),
    songs: old.songs.map((s, i) => (i ? s : withCredit(s, title))),
  });
  const clean = keepLibrary(old, named("Clean"));
  assert.equal(creditOf(clean.songs[0]).title, "Clean");
  assert.equal(clean.songs[1], old.songs[1]);
  assert.equal(keepLibrary(clean, named("Clean")), clean);
  assert.equal(
    creditOf(keepLibrary(clean, named("Cleaner")).songs[0]).title,
    "Cleaner",
  );
});

test("a play keeps the layout of the collection", () => {
  const old = library(1);
  const kept = keepLibrary(old, reconcilePlays(old, [["a", 1]]));
  assert.equal(kept.songs[0].localPlays, 1);
  assert.equal(songLayout(kept.songs), songLayout(old.songs));
  const next = library(2);
  next.songs[0].title = "Changed";
  assert.notEqual(
    songLayout(keepLibrary(old, next).songs),
    songLayout(old.songs),
  );
});

test("a cue on a track with a cleaned name keeps the folders", () => {
  const named = (cues, title = "Clean") =>
    library(1).songs.map((s, i) =>
      i ? s : withCredit({ ...s, mine: { cues } }, title),
    );
  const old = named([]);
  const next = named([{ key: "cue" }]).map((s, i) => (i ? old[i] : s));
  next[0].marks = { ...old[0].marks, bpm: 175 };
  next[0].meta = old[0].meta;
  keepLayout(old, next);
  assert.equal(songLayout(next), songLayout(old));
  const renamed = [withCredit(old[0], "Another"), ...old.slice(1)];
  keepLayout(old, renamed);
  assert.notEqual(songLayout(renamed), songLayout(old));
});

const ranked = {
  rows: ["a", "b", "c", "d"].map((id) => song(id)),
  reasons: new Map([["b", "Same key"]]),
  badges: new Map(),
};
const ids = (rows) => rows.map((s) => s.id);
const none = () => false;

test("a held order shows tracks as they are now and names those that left", () => {
  const pool = [song("d"), song("b", { energy: 4 }), song("a"), song("new")];
  const now = follow(
    ranked,
    pool,
    (id) => id,
    (s) => s.id === "a",
  );
  assert.deepEqual(ids(now.rows), ["a", "b", "c", "d"]);
  assert.deepEqual([...now.left], ["a", "c"]);
  assert.deepEqual(ids(staying(now.rows, now.left)), ["b", "d"]);
  assert.equal(now.rows[1], pool[1]);
  assert.equal(now.reasons, ranked.reasons);
  assert.ok(!isEmpty(now));
  // Back from the playlist, at the place it had.
  const back = follow(ranked, pool, (id) => id, none);
  assert.deepEqual(ids(staying(back.rows, back.left)), ["a", "b", "d"]);
  assert.ok(isEmpty(follow(ranked, [], (id) => id, none)));
});

test("a file that takes over for a row keeps its place and reason", () => {
  const file = song("f", { recordingId: "f" });
  const recording = (id) => (id === "b" || id === "c" ? "f" : id);
  const now = follow(ranked, [song("a"), file, song("d")], recording, none);
  // Two rows proved to be one recording.
  assert.deepEqual(ids(now.rows), ["a", "f", "d"]);
  assert.equal(now.left.size, 0);
  assert.equal(now.reasons.get("f"), "Same key");
  const offline = song("a", { unavailable: "File not found" });
  assert.deepEqual(
    [...follow(ranked, [offline], (id) => id, none).left],
    ["a", "b", "c", "d"],
  );
});

test("only what the DJ chose makes another question", () => {
  const target = {};
  assert.ok(sameQuestion([target, "all"], [target, "all"]));
  assert.ok(!sameQuestion([target, "all"], [{}, "all"]));
  assert.ok(!sameQuestion([target, "all"], [target, "unplayed"]));
});
