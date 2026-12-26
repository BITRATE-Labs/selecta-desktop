// Another DJ's playlists: their order and folders, and the playlist search.
import test from "node:test";
import assert from "node:assert/strict";
import { runnerImport } from "vite";
import { playlistRows } from "../src/playlist-tree.ts";
import { indexCrates, roomBrowser, roomLists } from "../src/shared-browser.ts";

globalThis.window = new EventTarget();
const { listIndex, matchList, rankTree } = (
  await runnerImport("./src/quick-search.ts")
).module;

const people = new Map([
  ["host", "Alex"],
  ["dj-1", "Bea"],
]);
const item = (key, folder) => ({ key, title: key.toUpperCase(), folder });
const page = (owner, offset, ...lists) => ({ owner, offset, lists });
const waiting = new Map();
const index = (now, sent, at = 1) =>
  indexCrates(now, sent, people, at, waiting);
const keys = (rows) => rows.map((c) => c.owner + ":" + c.key);

test("Each DJ keeps a place in the tree when their library changes", () => {
  let now = [];
  const get = (...args) => (now = index(now, page(...args)));
  get("dj-1", 0, item("z"));
  get("host", 0, item("z"), item("m"));
  // The next page follows the first, even with another DJ in between.
  get("host", 2, item("a"));
  const order = ["host:z", "host:m", "host:a", "dj-1:z"];
  assert.deepEqual(keys(now), order);
  get("dj-1", 0, item("z"), item("b"));
  assert.deepEqual(keys(now), [...order, "dj-1:b"]);
  get("host", 0, item("m"));
  assert.deepEqual(keys(now), ["host:m", "dj-1:z", "dj-1:b"]);
  assert.deepEqual(keys(index(now, page("dj-9", 0))), keys(now));
});

test("A changed library replaces the old one after its last page", () => {
  const some = (offset, more, ...lists) => ({
    ...page("host", offset, ...lists),
    more,
  });
  // The first time, each page shows as it arrives.
  let now = index([], some(0, true, item("a"), item("b")));
  assert.deepEqual(keys(now), ["host:a", "host:b"]);
  now = index(now, some(2, false, item("c")));
  now = index(now, page("dj-1", 0, item("z")));
  now = now.map((c) => ({ ...c, loaded: c.key !== "b", tracks: ["old"] }));
  const all = ["host:a", "host:b", "host:c", "dj-1:z"];
  const during = (sent, at) => {
    now = index(now, sent, at);
    assert.deepEqual(keys(now), all);
  };
  during(some(0, true, item("new"), item("gone")), 2);
  // An opened list keeps its tracks. One that is not here yet asks later.
  assert.deepEqual(now[0].tracks, ["old"]);
  assert.deepEqual(
    now.map((c) => c.loading),
    [false, true, false, false],
  );
  const same = now;
  during(some(2, true, item("lost")), 2);
  assert.equal(now, same, "nothing to draw");
  // Another change halfway starts over. Another DJ is not held up by it.
  during(some(0, true, item("c")), 3);
  all.push("dj-1:y");
  during(page("dj-1", 0, item("z"), item("y")), 4);
  during(some(1, true, item("b")), 4);
  now = index(now, some(2, false, item("d")), 4);
  assert.deepEqual(keys(now), [
    ...["host:c", "host:b", "host:d"],
    ...["dj-1:z", "dj-1:y"],
  ]);
  assert.ok(now.every((c) => !c.loading && !c.loaded && !c.tracks.length));
  // Sharing nothing any more shows at once.
  index(now, some(0, true, item("c")), 5);
  assert.deepEqual(keys(index(now, some(0, false), 6)), ["dj-1:z", "dj-1:y"]);
  // A DJ who left and came back starts without the pages from before.
  now = index(now, some(0, true, item("c")), 7);
  now = now.filter((c) => c.owner !== "host");
  now = index(now, some(0, true, item("p")), 8);
  now = index(now, some(1, false, item("q")), 8);
  assert.deepEqual(keys(now), ["host:p", "host:q", "dj-1:z", "dj-1:y"]);
});

const names = (rows) =>
  rows.map((r) => "  ".repeat(r.depth) + (r.name ?? r.list.crate.title));
const tree = (crates, folds = new Map()) =>
  playlistRows(
    roomLists(roomBrowser(crates).sources.values()),
    undefined,
    folds,
    "dj",
  );

test("Shared folders keep their nesting and the lists between them", () => {
  const sent = page(
    "host",
    0,
    item("all"),
    item("late", ["Rekordbox", "Sets"]),
    item("b", ["Rekordbox", "Sets", "2026"]),
    item("a", ["Rekordbox", "Sets", "2026"]),
    item("c", ["Rekordbox", "Sets"]),
    item("loose", ["Rekordbox"]),
  );
  const now = index([], sent);
  assert.deepEqual(names(tree(now)), [
    "ALL",
    "Rekordbox",
    "  Sets",
    "    LATE",
    "    2026",
    "      B",
    "      A",
    "    C",
    "  LOOSE",
  ]);
  // A folder stays folded when a folder before it appears.
  const key = tree(now).find((r) => r.name === "2026").key;
  sent.lists.splice(1, 0, item("new", ["Rekordbox", "First"]));
  const after = tree(index(now, sent, 2), new Map([[key, false]]));
  assert.deepEqual(
    after.filter((r) => r.open === false).map((r) => r.name),
    ["2026"],
  );
  // 0.7.12 sends no folders.
  const old = index([], page("host", 0, item("b"), item("a")));
  assert.deepEqual(names(tree(old)), ["B", "A"]);
});

test("A search finds shared lists by name, folder and DJ", () => {
  const room = [
    ...index([], page("host", 0, item("b", ["Sets"]))),
    ...index([], page("dj-1", 0, item("b"), item("c"))),
  ];
  const lib = { songs: [], demos: [], catalog: { playlists: [] } };
  const lists = listIndex(lib, room);
  const found = (q) => lists.filter(matchList(q)).map((l) => l.key);
  assert.equal(found("b").length, 3, "the DJ is called Bea");
  assert.deepEqual(found("bea c"), ['room:["dj-1","c"]']);
  assert.deepEqual(found("sets b"), ['room:["host","b"]']);
  assert.equal(lists[0].place, "Shared in room › Alex › Sets");
});

test("5,000 shared lists arrive and filter quickly", () => {
  const all = Array.from({ length: 5000 }, (_, i) =>
    item("list " + i, ["Rekordbox", "Folder " + (i >> 5)]),
  );
  let room = [];
  let start = performance.now();
  for (let i = 0; i < all.length; i += 40)
    room = index(room, page("host", i, ...all.slice(i, i + 40)));
  const arrive = performance.now() - start;
  assert.deepEqual(
    room.map((c) => c.key),
    all.map((l) => l.key),
  );
  const lists = listIndex({ songs: [], demos: [] }, room);
  start = performance.now();
  const texts = new Map(lists.map((l) => [l.key, l]));
  const entries = tree(room).filter((r) => r.kind === "list");
  const rows = rankTree(
    entries.map(({ key }) => ({ key, list: texts.get(key) })),
    "49 fold",
  );
  const type = performance.now() - start;
  assert.ok(rows.length > 100 && rows.length < 1000);
  console.log(
    `125 pages in ${arrive.toFixed(0)} ms, one key in ${type.toFixed(1)} ms`,
  );
  assert.ok(type < 250, "typing " + type);
});
