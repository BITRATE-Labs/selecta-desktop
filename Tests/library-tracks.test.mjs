import test from "node:test";
import assert from "node:assert/strict";
import { tracksFor } from "../src/library-tracks.ts";
import { djPlays, reconcilePlays } from "../src/library-catalog.ts";

const song = (id, file) => ({
  id,
  path: "Music/Set/" + file,
  title: id,
  artist: "Test",
  sourcePlays: 2,
});
const library = () => ({
  songs: [
    { ...song("elsewhere", "borrowed.mp3"), remote: true },
    song("a", "a.mp3"),
    song("b", "b.flac"),
    song("c", "c.mp3"),
  ],
  demos: [],
  recording_matches: [["a", "b"]],
  catalog: { beatport: { roots: ["Music"] } },
});

test("a play reuses recording and folder positions with fresh counts in every view", () => {
  const lib = library();
  const initial = tracksFor(lib);
  assert.equal(tracksFor({ ...lib, catalog: { ...lib.catalog } }), initial);
  const play = reconcilePlays(lib, [["a", 5]]);
  const next = tracksFor(play);
  const again = tracksFor(
    reconcilePlays(play, [
      ["b", 2],
      ["c", 3],
    ]),
  );
  for (const current of [next, again]) {
    assert.equal(current.copiesFor, initial.copiesFor);
    assert.equal(current.tree.folders, initial.tree.folders);
    assert.deepEqual(
      current.stats.all.map((s) => s.id),
      ["b", "c"],
    );
  }
  assert.deepEqual(again.stats.all.map(djPlays), [11, 5]);
  assert.deepEqual(again.copies.groups.get("a").map(djPlays), [4, 7]);
  assert.deepEqual(again.tree.pick("Music").map(djPlays), [11, 11, 5]);
  assert.deepEqual(next.tree.pick("Music").map(djPlays), [9, 9, 2]);
  assert.deepEqual(initial.stats.all.map(djPlays), [4, 2]);
  assert.deepEqual(tracksFor(lib).tree.pick("Music").map(djPlays), [4, 4, 2]);
});

test("membership, privacy, roots and matching edits invalidate the index", () => {
  const lib = library();
  const first = tracksFor(lib);
  const changed = tracksFor({ ...lib, recording_matches: [] });
  assert.equal(changed.stats.all.length, 3);
  const moved = tracksFor({
    ...lib,
    catalog: { beatport: { roots: ["Other"] } },
  });
  assert.equal(moved.tree.folders[0].name, "Other");
  const demo = tracksFor({ ...lib, demos: ["b"] });
  assert.deepEqual(
    demo.tree.pick("Music").map((s) => s.id),
    ["a", "c"],
  );
  const edited = tracksFor({
    ...lib,
    songs: lib.songs.map((s) =>
      s.id === "b" ? { ...s, privateTrack: true, path: "Other/b.flac" } : s,
    ),
  });
  assert.notEqual(edited.copiesFor, first.copiesFor);
  assert.equal(edited.stats.all.length, 3);
  assert.deepEqual(
    edited.tree.pick("Other").map((s) => s.id),
    ["b"],
  );
});
