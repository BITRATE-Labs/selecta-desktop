import test from "node:test";
import assert from "node:assert/strict";
import { recommend } from "../src/mix-marks.ts";
import { discoverySources, scopedSongs } from "../src/discovery.ts";
import {
  listeningHistory,
  saveSet,
  initialSet,
  readSets,
} from "../src/set-history.ts";

const song = (id, meta = {}, bpm = 174, key = "4A") => ({
  id,
  artist: "",
  title: id,
  marks: { bpm },
  key,
  meta,
});
const now = new Date(2026, 11, 22, 10);
const group = [
  { id: "loaded", at: 20 },
  { id: "known", at: 42 },
];
function list(
  rows,
  discover = true,
  history = { performed: new Set(), practiced: new Set() },
) {
  return recommend(
    rows,
    ["loaded"],
    "4A",
    174,
    "",
    [group],
    (s) => s.key,
    [],
    new Map(),
    new Set(["played"]),
    "",
    [],
    { discover, history, now },
  );
}
test("Discover gives fresh compatible tracks room without discarding proven doubles", () => {
  const rows = [
    song("known"),
    song("old"),
    song("added", { DateAdded: "2026-12-01" }),
    song("fresh", { ReleaseDate: "2026-12-21", DateAdded: "2026-12-20" }),
    song("slow", { ReleaseDate: "2026-12-21" }, 110, "7A"),
    song("loaded"),
    song("played"),
    { ...song("offline"), unavailable: "missing" },
  ];
  assert.equal(list(rows, false).rows[0].id, "known");
  const result = list(rows);
  assert.deepEqual(
    result.rows.map((s) => s.id),
    ["fresh", "added", "known", "old"],
  );
  assert.equal(result.badges.get("fresh"), "release");
  assert.equal(result.badges.get("added"), "added");
  assert.equal(result.badges.get("known"), "marked");
  assert.equal(result.badges.has("old"), false);
});
test("Discover separates practice from performance and rejects guessed dates", () => {
  const rows = [
    song("live"),
    song("unknown", { ReleaseDate: "2026-12-23", DateAdded: "2026-11-31" }),
    song("prep"),
    song("both"),
  ];
  const result = list(rows, true, {
    performed: new Set(["live", "both"]),
    practiced: new Set(["both", "prep"]),
  });
  assert.equal(result.rows[0].id, "prep");
  assert.equal(result.rows[1].id, "unknown");
  assert.equal(result.badges.get("prep"), "practice");
  assert.equal(result.badges.has("both"), false);
  assert.equal(result.badges.get("unknown"), "debut");
});
test("Discover can start a set without a master and never repeats a scoped track", () => {
  const recent = song("new", { ReleaseDate: "2026-12-22" });
  const rows = [song("old"), recent, recent, song("another")];
  const result = recommend(
    rows,
    [],
    "",
    0,
    "",
    [],
    (s) => s.key,
    [],
    new Map(),
    new Set(),
    "",
    [],
    {
      discover: true,
      now,
      history: listeningHistory([]),
    },
  );
  assert.deepEqual(
    result.rows.map((s) => s.id),
    ["new", "old", "another"],
  );
});
test("Saved set history includes solo passages, honors trims, and can be reclassified", () => {
  let data;
  const db = {
    getItem: () => data,
    setItem: (_, value) => {
      data = value;
    },
  };
  const hz = 48000;
  const draft = {
    ...initialSet({ name: "a", info: { frames: 100 * hz } }, []),
    start: 25 * hz,
    end: 75 * hz,
  };
  const passages = [
    { id: "before", start: 0, end: 25 * hz },
    { id: "during", start: 24 * hz, end: 36 * hz },
    { id: "later", start: 75 * hz, end: 90 * hz },
  ];
  saveSet("a", { ...draft, mode: "Practice" }, [], db, passages);
  const practice = listeningHistory(readSets(db));
  assert.deepEqual([...practice.practiced], ["during"]);
  assert.equal(practice.performed.size, 0);
  saveSet("a", { ...draft, mode: "Performance" }, [], db, passages);
  assert.deepEqual([...listeningHistory(readSets(db)).performed], ["during"]);
  assert.equal(listeningHistory(readSets(db)).practiced.size, 0);
  assert.deepEqual(
    [
      ...listeningHistory([{ mode: "Performance", pairs: [["one", "two"]] }])
        .performed,
    ],
    ["one", "two"],
  );
});
test("Playlist, crate folder, and local folder scopes use their own rows, including nested lists once", () => {
  const byList = new Map([
    ["a", { key: "a", name: "A", folder: ["Prep"], ids: ["1"] }],
    ["b", { key: "b", name: "B", folder: ["Prep", "New"], ids: ["1", "2"] }],
    ["c", { key: "c", name: "C", folder: ["Other"], ids: ["3"] }],
  ]);
  const catalog = {
    byList,
    folders: ["D:/Songs"],
    pick: (key) =>
      (
        byList.get(key)?.ids ??
        (key === "D:/Songs" ? ["4"] : ["1", "2", "3", "4"])
      ).map((id) => song(id)),
  };
  const sources = discoverySources(catalog);
  const ids = (name) =>
    scopedSongs(
      catalog,
      sources.find((s) => s.name === name),
    ).map((s) => s.id);
  assert.deepEqual(ids("Prep"), ["1", "2"]);
  assert.deepEqual(ids("Prep / New"), ["1", "2"]);
  assert.deepEqual(ids("Prep / A"), ["1"]);
  assert.deepEqual(ids("D:/Songs"), ["4"]);
});
