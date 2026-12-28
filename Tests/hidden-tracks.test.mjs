import assert from "node:assert/strict";
import test from "node:test";
import { hiddenKey, hiddenStore } from "../src/hidden-store.ts";
import { hiddenTracks } from "../src/hidden-tracks.ts";
import { computerSong } from "../src/computer-rows.ts";
import { playlistPositions } from "../src/playlist-additions.ts";
import { firstVisible } from "../src/queue-pick.ts";
import { opened } from "../src/shared-browser.ts";

function storage(initial) {
  const rows = new Map([[hiddenKey, initial]]);
  const access = () => ({
    getItem: (key) => rows.get(key),
    setItem: (key, value) => rows.set(key, value),
  });
  return { rows, access };
}
const track = (id, props) => ({
  id,
  title: "Same title",
  artist: "Test artist",
  path: id + ".wav",
  ...props,
});

test("hide survives reopening and undo only reverses this selection", async () => {
  const { rows, access } = storage();
  const store = hiddenStore(access);
  const observed = [];
  const off = store.subscribe(() => observed.push([...store.snapshot()]));
  const a = store.change(["a", "a"], true);
  assert.deepEqual(JSON.parse(rows.get(hiddenKey)), ["a"]);
  assert.equal(a.count, 1);
  const other = hiddenStore(access);
  assert.deepEqual([...other.snapshot()], ["a"]);
  other.change(["b"], true);
  await a.undo();
  assert.deepEqual(observed, [["a"], ["b"]]);
  off();
  other.refresh();
  const b = other.change(["b"], false);
  assert.equal(other.snapshot().size, 0);
  await b.undo();
  assert.deepEqual([...other.snapshot()], ["b"]);
});
test("bad storage cannot silently replace or forget hidden choices", () => {
  const { rows, access } = storage("broken");
  const bad = hiddenStore(access);
  assert.throws(() => bad.change(["a"], true));
  assert.equal(rows.get(hiddenKey), "broken");
  rows.set(hiddenKey, JSON.stringify(["a"]));
  const blocked = hiddenStore(() => ({
    ...access(),
    setItem() {
      throw Error("blocked");
    },
  }));
  assert.throws(() => blocked.change(["b"], true), /blocked/);
  assert.deepEqual([...blocked.snapshot()], ["a"]);
});
test("visibility preserves IDs, playlist positions, notes and unavailable rows", () => {
  const a = track("a"),
    b = track("b", { unavailable: "Offline" }),
    c = track("c");
  const lib = { songs: [a, b, c] };
  const rows = [a, b, c, a, c].map((t, index) => ({
    ...t,
    listRow: { index, note: String(index) },
  }));
  const ids = rows.map((t) => t.id);
  const all = hiddenTracks(lib, new Set());
  assert.equal(all.visible(rows), rows);
  const hidden = hiddenTracks(lib, all.keys([a, b, a], true));
  const next = hidden.visible(rows);
  assert.deepEqual(
    next.map((t) => t.listRow.note),
    ["2", "4"],
  );
  assert.deepEqual(playlistPositions(ids, next), [2, 4]);
  assert.equal(firstVisible(ids, hidden), 2);
  assert.equal(hidden.has(c), false);
  assert.deepEqual(hidden.recover([lib.songs]).tracks, [a, b]);
  assert.deepEqual([...hidden.keys([a], false)], ["a"]);
  assert.deepEqual(ids, ["a", "b", "c", "a", "c"]);
});
test("an imported row binds only to the same file and unhide removes its original key", () => {
  const a = track("r", { nativeRow: "r" });
  const keys = hiddenTracks({ songs: [a] }, new Set()).keys([a], true);
  const catalog = { native_ids: { r: { id: "local" } } };
  const file = track("local", { path: a.path });
  const hidden = hiddenTracks({ songs: [file], catalog }, keys);
  assert.ok(hidden.has(file) && hidden.hasId("r"));
  assert.deepEqual(hidden.keys([file], false), keys);
  const other = track("r", { path: "new.wav", nativeRow: "r" });
  const reused = hiddenTracks({ songs: [other] }, keys);
  assert.equal(reused.has(other), false);
  assert.deepEqual(reused.recover([[other]]).absent, [...keys]);
});
test("file replacements and selected provider references share a reversible choice", () => {
  const latest = track("new");
  const lib = {
    songs: [latest],
    catalog: { replaced: { old: "mid", mid: "new" } },
    beatport: { byId: new Map([["13", latest]]) },
  };
  const hidden = hiddenTracks(lib, new Set(["old", "ref:beatport:13"]));
  for (const k of ["bp:13", "ref:beatport:13", "mid", "new", "old"])
    assert.ok(hidden.hasId(k));
  assert.ok(!hidden.hasId("bp:14"));
  assert.deepEqual(hidden.recover([lib.songs]).tracks, [latest]);
  assert.deepEqual(
    [...hidden.keys([latest], false)],
    ["old", "ref:beatport:13"],
  );
  assert.ok(
    hiddenTracks(
      { catalog: { replaced: { a: "b", b: "a" } } },
      new Set(["a"]),
    ).hasId("a"),
  );
});
test("a room or computer can disappear without losing the ability to restore", () => {
  const exact = "f".repeat(64);
  const remote = computerSong("other", {
    id: exact,
    key: "row",
    title: "Song",
    artist: "Test",
    musical_key: "",
  });
  const local = track(exact);
  const lib = { songs: [] };
  const keys = hiddenTracks(lib, new Set()).keys([remote], true);
  assert.deepEqual([...keys], [exact]);
  const hidden = hiddenTracks(lib, keys);
  assert.ok(hidden.has(remote));
  assert.ok(hidden.has(local));
  assert.ok(hidden.hasId("pc:other:" + exact));
  assert.deepEqual(hidden.recover([]).absent, [exact]);
  assert.deepEqual(hidden.recover([[remote], [local]]).tracks, [remote]);
  opened.set("share", exact);
  try {
    assert.ok(hidden.hasId("share"));
    assert.ok(hiddenTracks(lib, new Set(["share"])).has(local));
  } finally {
    opened.delete("share");
  }
});

test("repeated rankings reuse the collection while a playlist follows its new order", () => {
  const a = track("a"),
    b = track("b"),
    c = track("c");
  const songs = [a, b, c];
  const hidden = hiddenTracks({ songs }, new Set(["b"]));
  assert.deepEqual(hidden.visible(songs), [a, c]);
  assert.equal(hidden.visible(songs), hidden.visible(songs));
  const list = songs.slice();
  assert.deepEqual(hidden.visible(list), [a, c]);
  list.reverse();
  assert.deepEqual(hidden.visible(list), [c, a]);
  assert.equal(hiddenTracks({ songs }, new Set()).visible(songs), songs);
});
