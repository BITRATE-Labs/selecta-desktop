import assert from "node:assert/strict";
import test from "node:test";
import { retained } from "../src/track-order.ts";
import { rowAfter } from "../src/select-next.ts";
import { playlistPositions, withAdditions } from "../src/playlist-additions.ts";
import {
  atDeck,
  fromList,
  noteText,
  playlistTracks,
  placedRows,
  updatedPlaylists,
  rememberRow,
  restoreRows,
  ownGroups,
} from "../src/library-notes.ts";

test("creating a playlist keeps the collection and prior playlists in place", () => {
  const previous = {
    key: "mine-a",
    ids: ["a"],
    rows: ["a0"],
    notes: { a0: "Intro" },
  };
  const base = {
    generation: 4,
    songs: [{ id: "a" }],
    catalog: { playlists: [previous] },
  };
  const change = {
    generation: 5,
    created: true,
    placement: { key: "mine-b", name: "New", ids: [], rows: [] },
  };
  const added = updatedPlaylists(base, change);
  assert.deepEqual(added[0], { ...change.placement, folder: [] });
  assert.equal(added[1], previous);
  assert.equal(base.catalog.playlists.length, 1);
  const seeded = { ...change.placement, ids: ["a", "a"], rows: ["b0", "b1"] };
  assert.deepEqual(
    updatedPlaylists(base, { ...change, placement: seeded })[0].rows,
    seeded.rows,
  );
  for (const other of [
    { generation: 6 },
    { created: false },
    { placement: previous },
    { placement: { ...seeded, ids: ["missing"] } },
  ])
    assert.equal(updatedPlaylists(base, { ...change, ...other }), undefined);
});

test("store receipts stay out of inherited notes and leave personal notes alone", () => {
  for (const text of [
    "Purchased at Beatport",
    " purchased  at  Beatport.com. ",
    "Purchased at www.beatport.com",
  ]) {
    const song = { meta: { Comments: text } };
    assert.equal(noteText(song, false), "");
    assert.equal(noteText({ ...song, notes: { track: text } }, false), text);
    assert.equal(noteText({ ...song, listRow: { note: text } }, true), text);
  }
  const comment = "  Purchased at Beatport - start on 16   ";
  assert.equal(noteText({ meta: { Comments: comment } }, false), comment);
});

test("player metadata stays out of deck notes without hiding a DJ's text", () => {
  const fields = Array(12).fill("0000000A");
  fields[3] = "0000000000012345";
  for (const payload of [fields.join(" "), "00000abc ".repeat(10)]) {
    const song = { meta: { Comments: payload } };
    assert.equal(noteText(song, false), "");
    assert.equal(
      noteText({ ...song, notes: { track: payload } }, false),
      payload,
    );
    assert.equal(
      noteText({ ...song, listRow: { note: "Go here" } }, true),
      "Go here",
    );
    assert.equal(
      noteText({ meta: { Comments: "Start " + payload } }, false),
      "Start " + payload,
    );
  }
  assert.equal(
    noteText({ meta: { Comments: "00000001 00000002" } }, false),
    "00000001 00000002",
  );
});

const track = {
  id: "a",
  notes: { track: "Play late" },
  meta: { Comments: "Imported" },
};
const list = {
  key: "mine-test",
  name: "Practice",
  ids: ["a", "missing", "a"],
  rows: ["a0", "m0", "a1"],
  notes: { a1: "Last chorus" },
};
const items = new Map([["a", track]]);

test("local placements keep notes on surviving occurrences and never reuse a removed note", () => {
  const move = {
    key: list.key,
    name: "New order",
    ids: ["a", "a"],
    rows: ["a1", "a0"],
  };
  const moved = placedRows(list, move);
  assert.equal(moved.name, move.name);
  assert.equal(playlistTracks(moved, items)[0].listRow.note, "Last chorus");
  const removed = placedRows(moved, { ...move, ids: ["a"], rows: ["a0"] });
  assert.deepEqual(placedRows(removed, move).notes, {});
  assert.equal(placedRows(list, { ...move, key: "another" }), list);
  assert.deepEqual(list.notes, { a1: "Last chorus" });
});

test("a linked repeat keeps its original address after binding to a local file", () => {
  const link = {
    file: "source",
    stamp: "1",
    rowNotes: { edition: { "rb:1#1": "Encore" } },
  };
  const source = {
    key: "edition",
    originIds: ["rb:1", "rb:1"],
    ids: ["a", "a"],
  };
  const list = withAdditions(source, new Map(), link);
  const rows = playlistTracks(list, items);
  assert.deepEqual(
    rows.map((t) => t.listRow.row),
    ["rb:1#0", "rb:1#1"],
  );
  assert.equal(noteText(rows[0], true), "Play late");
  assert.equal(noteText(rows[1], true), "Encore");
  assert.deepEqual(playlistPositions(list.ids, [rows[1]]), [1]);
});

test("filter, background sort and controller advance keep the actual repeat", () => {
  const rows = playlistTracks(list, items);
  assert.deepEqual(playlistPositions(list.ids, [rows[1]]), [2]);
  const moved = playlistTracks(
    {
      ...list,
      ids: ["a", "a"],
      rows: ["a1", "a0"],
      notes: { a1: "Updated" },
    },
    items,
  );
  const waiting = retained(rows, moved, items);
  assert.deepEqual(
    waiting.map((t) => t.listRow?.row),
    ["a0", "a1"],
  );
  assert.equal(waiting[1].listRow.note, "Updated");
  assert.deepEqual(retained(rows, [moved[0]], items), [moved[0]]);
  assert.equal(rowAfter({ pane: 0, rows, at: 0 }, moved), -1);
  assert.equal(rowAfter({ pane: 0, rows, at: 1 }, moved), 1);
  assert.equal(rowAfter({ pane: 0, rows, at: 0 }, [moved[0]]), 0);
});

test("an occurrence keeps its row and note when other tracks are missing", () => {
  const rows = playlistTracks(list, items);
  assert.deepEqual(
    rows.map((t) => t.listRow?.index),
    [0, 2],
  );
  assert.equal(rows[0].listRow.row, "a0");
  assert.equal(rows[1].listRow.row, "a1");
  assert.equal(noteText(rows[1], true), "Last chorus");
  assert.equal(noteText(rows[0], true), "Play late");
  assert.equal(noteText(rows[1], false), "Play late");
  assert.equal(noteText({ ...track, notes: undefined }, false), "Imported");
  assert.equal(noteText({ ...track, notes: undefined }, true), "");
  assert.equal(track.listRow, undefined);
});

test("a deck follows the loaded row through rename, reorder and changed text until the next load", () => {
  const clicked = fromList(track, list, 2);
  const file = { id: "resolved", rev: 5 };
  const saved = rememberRow(clicked, file.id, 4);
  assert.deepEqual(saved, { key: list.key, row: "a1", id: "resolved", rev: 5 });
  const moved = {
    ...list,
    name: "Renamed",
    ids: ["resolved", "a"],
    rows: ["a1", "a0"],
    notes: { a1: "New text" },
  };
  assert.equal(atDeck(saved, file, moved)?.note, "New text");
  assert.equal(atDeck(saved, file, { ...moved, rows: ["a0"] }), undefined);
  assert.equal(atDeck(saved, file, { ...moved, key: "other" }), undefined);
  assert.equal(atDeck(saved, { ...file, rev: 6 }, moved), undefined);
  assert.equal(atDeck(saved, { ...file, id: "other" }, moved), undefined);
  assert.equal(rememberRow(track, file.id, 4), undefined);
});

test("Undo restores exactly the removed occurrences and their notes", () => {
  const restore = restoreRows(list, [[2, "a"]]);
  assert.deepEqual(restore, {
    action: "restore",
    key: list.key,
    before: list.ids,
    rows: [2],
    keys: list.rows,
    notes: list.notes,
  });
});

test("playlist groups are one deep, keep list order and expose deleted-folder orphans", () => {
  const folders = [
    { key: "b", name: "Slow" },
    { key: "a", name: "Fast" },
  ];
  const lists = [
    { key: "2", group: "b" },
    { key: "3", group: "gone" },
    { key: "1", group: "b" },
    { key: "4" },
  ];
  assert.deepEqual(
    ownGroups(lists, folders).map(({ group, lists }) => [
      group?.name,
      lists.map((l) => l.key),
    ]),
    [
      ["Fast", []],
      ["Slow", ["2", "1"]],
      [undefined, ["3", "4"]],
    ],
  );
});
