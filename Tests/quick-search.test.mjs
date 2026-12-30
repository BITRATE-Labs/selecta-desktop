import test from "node:test";
import assert from "node:assert/strict";
import { runnerImport } from "vite";
import {
  beatportFolder,
  parentFolders,
  playlistRows,
} from "../src/playlist-tree.ts";

globalThis.window = new EventTarget();
const { module: quick } = await runnerImport("./src/quick-search.ts");
const { module: menus } = await runnerImport("./src/menu-actions.ts");
const { module: registry } = await runnerImport("./src/settings-registry.ts");
const { listIndex, rankLists, rankSettings, rankTree, results, stepFilter } =
  quick;

const list = (key, name, ...folder) => ({ key, name, folder, ids: [] });
const index = (...lists) => listIndex({ catalog: { playlists: lists } }, []);
const keys = (rows) => rows.map((x) => x.key);
const many = (n, make) => Array.from({ length: n }, (_, i) => make(i));
const shape = (rows) => rows.map((r) => r.kind);

test("Left and right step through the filters and wrap", () => {
  const walk = (by) => {
    const seen = ["all"];
    for (let i = 0; i < quick.filters.length; i++)
      seen.push(stepFilter(seen.at(-1), by));
    return seen;
  };
  const order = ["all", "tracks", "playlists", "actions", "settings", "all"];
  assert.deepEqual(walk(1), order);
  assert.deepEqual(walk(-1), order.toReversed());
});

test("Every settings section can be opened by name, including Advanced", () => {
  const tabs = quick.settingDestinations([], "");
  assert.deepEqual(
    tabs.map(({ tab }) => tab),
    registry.sections.map(([tab]) => tab),
  );
  for (const [tab, label] of registry.sections) {
    for (const q of [label, "settings " + label, label + " preferences"]) {
      assert.equal(quick.settingDestinations([], q)[0]?.tab, tab, q);
    }
  }
  assert.equal(quick.settingDestinations([], "settings")[0].key, "settings");
  assert.deepEqual(quick.settingDestinations([], "key lock"), []);
});

test("Only enabled navigation appears in Actions and running it uses the menu handler", () => {
  let opened = 0;
  const find = "view display";
  const run = () => opened++;
  const items = {
    View: [
      { name: "Tools…", id: "open-tools", key: "?", find, run },
      { name: "Reset", run },
      { name: "Start", hidden: true, find, run },
      { name: "Pause", unavailable: true, find, run },
      { name: "Desktop…", id: "device", find, run },
    ],
  };
  globalThis.selectaUnavailable = (id) =>
    id === "device" ? "Desktop only" : undefined;
  try {
    const actions = menus.menuActions(items);
    assert.deepEqual(
      actions.map((a) => a.label),
      ["Tools"],
    );
    assert.equal(quick.rankActions(actions, "display TO").length, 1);
    assert.equal(quick.rankActions(actions, "reset").length, 0);
    assert.equal(quick.rankActions(actions, "!!!").length, 0);
    assert.deepEqual(results("all", "", [], [], [], actions), []);
    const [hit] = results("actions", "", [], [], [], actions);
    assert.equal(hit.id, "action:open-tools");
    assert.equal(hit.action.shortcut, "?");
    assert.equal(opened, 0);
    hit.action.run();
    assert.equal(opened, 1);
    items.View[0].unavailable = true;
    assert.deepEqual(menus.menuActions(items), []);
  } finally {
    delete globalThis.selectaUnavailable;
  }
});

test("Every list in the library tree can be found, in tree order", () => {
  const link = (...lists) => ({ lists, items: {}, missing: 0 });
  const lib = {
    songs: [],
    demos: [],
    beatport: { tracks: [], lists: [list("bp-1", "Chart")] },
    catalog: {
      playlists: [list("mine-1", "Friday")],
      linked: link(list("rb-1", "Closers", "Sets", "2026")),
      collections: { serato: { link: link(list("se-1", "Crate")) } },
    },
  };
  const room = [{ owner: "dj-2", key: "a", title: "Shared set", name: "Ana" }];
  assert.deepEqual(
    listIndex(lib, room).map((l) => [l.key, l.name, l.place]),
    [
      ['room:["dj-2","a"]', "Shared set", "Shared in room › Ana"],
      ["mine-1", "Friday", "Your playlists"],
      ["bp-1", "Chart", "Beatport"],
      ["rb-1", "Closers", "Rekordbox › Sets › 2026"],
      ["se-1", "Crate", "Serato"],
    ],
  );
});

test("Personal folders appear before loose playlists in search, including after a folder is deleted", () => {
  const catalog = {
    playlists: [
      list("mine-1", "Weekend"),
      { ...list("mine-2", "Late"), group: "mine-group" },
    ],
    folders: [{ key: "mine-group", name: "Practice" }],
  };
  const search = () => listIndex({ songs: [], demos: [], catalog }, []);
  assert.deepEqual(keys(search()), ["mine-2", "mine-1"]);
  assert.deepEqual(keys(rankLists(search(), "practice late")), ["mine-2"]);
  assert.equal(search()[0].place, "Your playlists › Practice");
  catalog.folders = [];
  assert.deepEqual(keys(search()), ["mine-1", "mine-2"]);
  assert.deepEqual(rankLists(search(), "practice"), []);
});

test("Playlists sort by how well the name matches, then by tree order", () => {
  const rows = index(
    list("folder", "Openers", "Drum Rollers"),
    list("inside", "Bedrumming"),
    list("word", "Late drum"),
    list("word2", "Heavy (drum)"),
    list("starts", "Drum & bass"),
    list("exact", "DRUM"),
    list("none", "House"),
  );
  assert.deepEqual(keys(rankLists(rows, " drum ")), [
    "exact",
    "starts",
    "word",
    "word2",
    "inside",
    "folder",
  ]);
  // Words may be split between the name and its folders.
  assert.deepEqual(keys(rankLists(rows, "rollers open")), ["folder"]);
  assert.deepEqual(rankLists(rows, "drum zzz"), []);
  assert.equal(rankLists(rows, "").length, 7);
});

test("The tree's search puts a friend's exact name before the source in view", () => {
  // As the tree gives them: the source in view, then the others.
  const rows = index(
    list("here", "Late warm up"),
    list("here-folder", "Openers", "Warm up"),
    list("here-starts", "Warm up 2026"),
    list("friend", "Warm up"),
    list("friend-starts", "Warm up tools"),
    list("rest", "My warm up"),
    list("none", "Peak time"),
  ).map((list) => ({ key: list.key, list }));
  const found = rankTree(rows, " warm  UP ");
  assert.deepEqual(keys(found), [
    "friend",
    "here-starts",
    "friend-starts",
    "here",
    "here-folder",
    "rest",
  ]);
});

test("descriptions find real controls without turning unrelated music queries into settings", () => {
  const rows = registry.rows.filter((row) => row.section);
  for (const [query, key] of [
    ["start the first song when I double-click", "load.practicePlay"],
    ["stop playing automatically", "load.practicePlay"],
    ["the thing that plays when i click twice", "load.practicePlay"],
    ["autopaly", "load.practicePlay"],
    ["make the deck waves taller", "view.overviewHeight"],
    ["bar colour", "view.barColor"],
    ["bar color", "view.barColor"],
    ["downbeats are hard to see", "view.barColor"],
    ["playhead color", "view.needleColor"],
    ["more songs on screen", "view.dense"],
    ["turn up the volume when I play alone", "solo_fader"],
    ["full volume on load", "solo_fader"],
    ["maximum volume when loading a song", "solo_fader"],
    ["why does the volume jump to 100% when I load a track", "solo_fader"],
    ["sparkles on my volume slider", "solo_fader"],
    ["turn off the sparkles", "solo_fader"],
    ["auto raise the volume", "solo_fader"],
    ["full voluem on load", "solo_fader"],
    ["make the track name sit further behind the playhead", "view.trackOffset"],
    ["jump to drops with cue buttons", "stop_sections"],
    ["choose a deck automatically", "smart_load"],
    ["turn the glow around play off", "view.playPulse"],
  ])
    assert.equal(rankSettings(rows, query)[0]?.key, key, query);
  for (const name of ["night", "unrelated thing", "zzzz", "bonjour monsieur"])
    assert.deepEqual(rankSettings(rows, name), []);
  assert.deepEqual(
    rankSettings(
      rows.filter((row) => row.key !== "load.practicePlay"),
      "autopaly",
    ),
    [],
  );
});

test("Settings sort by label before other matches", () => {
  const row = (key, label, words) => ({ key, label, words, section: "decks" });
  const rows = [
    row("other", "Pads", "lock"),
    row("inside", "Key lock on load"),
    row("starts", "Lock sizes"),
    row("no", "Meters"),
  ];
  assert.deepEqual(keys(rankSettings(rows, "lock")), [
    "starts",
    "inside",
    "other",
  ]);
  assert.equal(rankSettings(rows, " ").length, 4);
  assert.deepEqual(rankSettings(rows, "zzz"), []);
});

test("All puts tracks first and leaves room for the other groups", () => {
  const tracks = many(300, (i) => ({ id: "t" + i }));
  const lists = many(20, (i) => ({ key: "l" + i }));
  const settings = many(20, (i) => ({ key: "s" + i }));
  const all = (q, t, l, s, filter = "all") => results(filter, q, t, l, s);
  const mixed = all("friday", tracks, lists, settings);
  assert.deepEqual(shape(mixed), [
    ...many(5, () => "track"),
    ...many(5, () => "list"),
    ...many(5, () => "setting"),
  ]);
  assert.equal(all("friday", tracks, [], []).length, 100);
  assert.equal(all("friday", tracks, [], settings).length, 10);
  assert.equal(all("friday", [], lists, [])[0].kind, "list");
  // No text and one letter show tracks only, exactly as before.
  for (const q of ["", "  ", "f"])
    assert.deepEqual(
      shape(all(q, tracks, lists, settings)),
      many(100, () => "track"),
    );
  // One letter that no track has shows the rest instead of nothing.
  assert.deepEqual(shape(all("f", [], lists.slice(0, 1), settings)), [
    "list",
    ...many(5, () => "setting"),
  ]);
  assert.deepEqual(all(" ", [], lists, settings), []);
  assert.equal(all("friday", tracks, lists, settings, "tracks").length, 100);
  assert.equal(all("f", tracks, lists, settings, "playlists").length, 20);
  assert.equal(all("", tracks, lists, settings, "settings").length, 20);
});

test("A nested playlist names the folders that must be open", () => {
  const lists = [
    list("a", "A"),
    list("b", "B", "Sets", "2026"),
    list("c", "C", "Sets"),
    list("d", "D", "Other"),
  ];
  const outline = [
    { key: "sets", name: "Sets", depth: 0, at: 1 },
    { key: "2026", name: "2026", depth: 1, at: 1 },
    { key: "empty", name: "Empty", depth: 0, at: 3 },
    { key: "other", name: "Other", depth: 0, at: 3 },
  ];
  assert.deepEqual(parentFolders(lists, outline, "a"), []);
  assert.deepEqual(parentFolders(lists, outline, "b"), ["sets", "2026"]);
  assert.deepEqual(parentFolders(lists, outline, "c"), ["sets"]);
  assert.deepEqual(parentFolders(lists, outline, "d"), ["other"]);
  assert.deepEqual(parentFolders(lists, outline, "zz"), []);
  // Older exports have no outline. Opening the parents shows the playlist.
  for (const l of lists) {
    const shut = new Map(
      playlistRows(lists, undefined, new Map()).flatMap((r) =>
        r.kind === "branch" ? [[r.key, false]] : [],
      ),
    );
    for (const key of parentFolders(lists, undefined, l.key))
      shut.set(key, true);
    assert.ok(keys(playlistRows(lists, undefined, shut)).includes(l.key));
  }
});

test("Only Rekordbox's Beatport playlists are in a folder", () => {
  const folder = (key, note) => beatportFolder({ ...list(key, "A"), note });
  assert.equal(folder("bp-playlist-1"), "");
  assert.equal(folder("bp-chart-1"), "");
  assert.equal(folder("bp-rekordbox-1", "From Rekordbox"), "From Rekordbox");
  assert.equal(folder("bp-rekordbox-1"), "Not cached yet");
});
