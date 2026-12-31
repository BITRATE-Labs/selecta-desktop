import assert from "node:assert/strict";
import test from "node:test";
import { attachBeatport } from "../src/beatport-data.ts";
import {
  decorate,
  keepLayout,
  reconcilePlays,
  sameLists,
  songLayout,
} from "../src/library-catalog.ts";
import { withAnswer } from "../src/library-answer.ts";

const hash = (n) => n.toString(16).padStart(64, "0");
const browse = (raw) => attachBeatport(decorate(structuredClone(raw)));
const recording = (id, title) => ({
  id,
  title,
  artist: "Test",
  label: "",
  isrc: "",
  key: "4A",
  bpm: 174,
  seconds: 300,
});

// A row of each kind: plain, linked from a file, from Beatport with and
// without its artist, a Beatport number that waits for a choice, private,
// offline, and a playlist entry without a file.
function full() {
  const song = (n, more = {}) => ({
    id: hash(n),
    title: "Title " + n,
    artist: "Artist " + n,
    key: "",
    marks: { bpm: 120, grid: 0, cue: 0, drop: 0 },
    tagged: false,
    has_grid: false,
    path: "C:/Music/" + n + ".wav",
    ...more,
    meta: { TotalTime: "300", ...more.meta },
  });
  const songs = [
    song(1),
    song(2, { meta: { Comments: "File" } }),
    song(3, { meta: { BeatportID: "70001" }, title: "Shelf", artist: "Test" }),
    song(4, { meta: { BeatportID: "70002" }, title: "Match", artist: "" }),
    song(5, { meta: { BeatportID: "70003" }, title: "One of two" }),
    song(6, { meta: { BeatportID: "70003" }, title: "Two of two" }),
    song(7),
    song(8),
  ];
  const list = (key, ids) => ({
    key,
    name: key,
    folder: [],
    ids,
    rows: ids.map((_, i) => key + "#" + i),
  });
  return {
    generation: 9,
    demos: [],
    root: "",
    qa: "",
    totals: { [hash(1)]: 2 },
    songs,
    catalog: {
      local: { [hash(2)]: { manual: false, cues: [], hidden: [] } },
      notes: {
        [hash(3)]: { track: "Old" },
        "ref:soundcloud:5": { track: "Buy" },
      },
      native_ids: {},
      playlists: [
        list("mine-1", [hash(1), "ref:soundcloud:5"]),
        list("mine-2", [hash(7)]),
      ],
      playlist_references: { "ref:soundcloud:5": { Name: "Away" } },
      shelf: { "mine-1": { rows: [{ key: "mine-1#0", note: "Intro" }] } },
      private_lists: ["mine-2"],
      private_tracks: [hash(8)],
      linked: {
        file: "x.xml",
        stamp: "1",
        missing: 0,
        skipped_refs: 0,
        lists: [],
        items: {
          [hash(2)]: {
            fields: { Name: "Title 2", PlayCount: "4", Genre: "Test" },
            issue: "",
            cues: [{ key: "a", at: 5, kind: "cue" }],
            tempos: [],
            markers: [],
          },
        },
      },
      beatport: {
        files: {},
        pinned: {},
        automatic: {
          70002: {
            edit: hash(4),
            anchor: hash(1),
            reason: "audio",
            credit: "Filled in",
          },
        },
        unavailable: [hash(7)],
        review: ["70003"],
        sets: {
          a: {
            key: "a",
            name: "A",
            items: [recording("70001", "Shelf"), recording("70003", "One")],
          },
        },
      },
    },
  };
}

// The desk's own test compares its answers with its full library. The same
// changes here have to give the rows that a full read would.
const cue = { manual: false, hidden: [], cues: [{ key: "c", at: 9, slot: 0 }] };
const grid = { bpm: 174, grid: 960, cue: 960, drop: 5000 };
function change(raw, n, { file, mine, notes }) {
  const id = typeof n === "number" ? hash(n) : n;
  const song = raw.songs.find((s) => s.id === id);
  if (song)
    Object.assign(song, file, { meta: { ...song.meta, ...file?.meta } });
  const { catalog } = raw;
  if (mine === null) delete catalog.local[id];
  else if (mine) catalog.local[id] = mine;
  if (notes === null) delete catalog.notes[id];
  else if (notes) catalog.notes[id] = notes;
  return {
    id,
    file: song ?? null,
    mine: catalog.local[id] ?? null,
    notes: catalog.notes[id] ?? null,
  };
}
function after(...changes) {
  const raw = full();
  const before = browse(raw);
  raw.generation += changes.length;
  const tracks = changes.map(([n, what]) => change(raw, n, what));
  const answer = structuredClone({
    generation: raw.generation,
    tracks,
    lists: [],
  });
  return { before, now: withAnswer(before, answer), fresh: browse(raw) };
}

test("an answer about tracks gives the rows of a full read", () => {
  const measured = {
    marks: grid,
    has_grid: true,
    tagged: true,
    key: "Am",
    meta: { GridAnalysis: "ok" },
  };
  const kinds = {
    cue: { mine: cue },
    "all cues removed": { mine: null },
    note: { notes: { track: "New" } },
    "note cleared": { notes: null },
    grid: { file: measured, mine: { ...cue, pinned: ["grid"] } },
  };
  for (const [name, what] of Object.entries(kinds))
    for (const n of [1, 2, 3, 4, 5, 7, 8, "ref:soundcloud:5"]) {
      if (typeof n === "string" && !name.startsWith("note")) continue;
      const { before, now, fresh } = after([n, what]);
      // A row for the choice between two files is made from the first one.
      if (name === "grid" && n === 5) {
        assert.equal(now, undefined);
        continue;
      }
      assert.deepEqual(now, fresh, name + " on " + n);
      // One new row. Lists, rankings and the folder tree can stay.
      const id = typeof n === "number" ? hash(n) : n;
      const other = now.songs.filter((s, i) => s !== before.songs[i]);
      assert.deepEqual(
        other.map((s) => s.id),
        [id],
        name,
      );
      assert.equal(songLayout(now.songs), songLayout(before.songs));
      assert.equal(now.catalog.playlists, before.catalog.playlists);
    }
  const several = after([1, kinds.cue], [3, kinds.grid], [2, kinds.note]);
  assert.deepEqual(several.now, several.fresh);
});

test("the folder tree stays for marks, cues and notes, not for files", () => {
  const { songs, catalog } = browse(full());
  const kept = (change) => {
    // As the layers above the library do: every row is a new object.
    const next = songs.map((s) => ({ ...s, meta: { ...s.meta } }));
    next[1] = { ...next[1], ...change };
    keepLayout(songs, next);
    return songLayout(next) === songLayout(songs);
  };
  for (const light of [
    {},
    { marks: grid, has_grid: true, tagged: true, key: "Am" },
    { mine: cue, notes: { track: "New" }, localPlays: 9, tags: [] },
    { meta: { ...songs[1].meta, GridAnalysis: "ok", Loudness: "-9" } },
  ])
    assert.ok(kept(light), JSON.stringify(light));
  for (const file of [
    { path: "D:/Moved.wav" },
    { title: "Other" },
    { unavailable: "Offline" },
    { privateTrack: true },
    { meta: { ...songs[1].meta, TotalTime: "10" } },
  ])
    assert.ok(!kept(file), JSON.stringify(file));
  const fewer = songs.slice(1);
  keepLayout(songs, fewer);
  assert.notEqual(songLayout(fewer), songLayout(songs));
  assert.ok(sameLists(catalog, { ...catalog, local: {}, notes: {} }));
  assert.ok(!sameLists(catalog, { ...catalog, private_tracks: [] }));
});

test("an answer keeps plays that were counted meanwhile", () => {
  const raw = full();
  const played = reconcilePlays(browse(raw), [[hash(1), 3]]);
  const tracks = [change(raw, 1, { mine: cue })];
  const now = withAnswer(played, { generation: 10, tracks, lists: [] });
  assert.equal(now.songs[0].localPlays, 3);
  assert.deepEqual(now.songs[0].mine, cue);
});

test("an answer about playlists changes only those, or asks for everything", () => {
  const base = browse(full());
  const [first, second] = base.catalog.playlists;
  const given = (...lists) =>
    withAnswer(base, { generation: 10, tracks: [], lists });
  const made = { key: "mine-3", name: "New", ids: [hash(1)], rows: ["n0"] };
  const added = given({ ...made, created: true });
  assert.deepEqual(added.catalog.playlists[0], { ...made, folder: [] });
  assert.equal(added.catalog.playlists[1], first);
  assert.equal(added.songs, base.songs);
  assert.equal(added.generation, 10);
  assert.equal(base.catalog.playlists.length, 2);
  const kept = { key: "mine-2", name: "Later", ids: [hash(1)], rows: ["b"] };
  // One of its rows is offline. Without it that row can leave the library.
  assert.equal(second.ids[0], hash(7));
  assert.equal(given(kept), undefined);
  assert.equal(given(made), undefined, "a list it never heard of");
  assert.equal(given({ ...made, created: true, ids: ["missing"] }), undefined);
  assert.equal(given({ ...made, key: "mine-1", created: true }), undefined);
});
