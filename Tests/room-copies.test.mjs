import { test } from "node:test";
import assert from "node:assert/strict";
import { RoomCopies, borrowedCopy, originalRow } from "../src/room-copies.ts";
import { sharedOrigin } from "../src/shared-browser.ts";
import { matchesAudio } from "../src/audio-filter.ts";
import { playlistTracks } from "../src/library-notes.ts";
const remoteId = "f".repeat(64);
const grant = {
  owner: "host",
  revision: 7,
  offset: 0,
  lists: [{ dj: true }],
  more: false,
};
const row = {
  id: "ref:beatport:81",
  title: "Reference",
  artist: "Artist",
  path: "",
  unavailable: "No local audio",
  meta: { TotalTime: "301.20" },
};
const page = {
  owner: "host",
  op: "copies",
  page: {
    revision: 7,
    offset: 0,
    rows: [{ number: 81, id: remoteId, seconds: 302 }],
    next: null,
  },
};
const populate = () => {
  const c = new RoomCopies();
  c.index(grant, "DJ");
  c.request(async () => {});
  assert.ok(c.accept(page));
  return c;
};

test("a room copy fills each occurrence without replacing a local playlist identity, position or note", () => {
  const c = populate();
  const list = {
    key: "mine-1",
    ids: [row.id, row.id],
    rows: ["first", "second"],
    notes: { second: "End" },
  };
  const tracks = playlistTracks(list, new Map([[row.id, row]]));
  for (const original of tracks) {
    const t = c.resolve(original);
    assert.equal(t.id, row.id);
    assert.equal(t.unavailable, undefined);
    assert.equal(t.remote, true);
    assert.equal(sharedOrigin(t).owner, "host");
    assert.equal(borrowedCopy(t).file, remoteId);
    assert.equal(originalRow(t), original);
    assert.deepEqual(t.listRow, original.listRow);
    assert.equal(matchesAudio(t, false, "any"), true);
    assert.equal(matchesAudio(t, true, "any"), false);
  }
  assert.equal(c.resolve(tracks[1]).listRow.note, "End");
  assert.equal(sharedOrigin(row), undefined);
  assert.equal(row.unavailable, "No local audio");
});

test("store rows and links match the catalogue number, never by title or conflicting duration", () => {
  const c = populate();
  const bp = { ...row, id: "bp:81", beatport: { id: "81", state: "missing" } };
  assert.equal(borrowedCopy(c.resolve(bp)).file, remoteId);
  for (const t of [
    { ...row, id: "ref:beatport:82" },
    { ...row, id: "ref:soundcloud:81" },
    { ...row, id: "81" },
    { ...row, id: "ref:beatport:081" },
    { ...bp, beatport: { id: "81", state: "separate" } },
    { ...bp, id: "bp:2" },
    { ...row, privateTrack: true },
    { ...row, unavailable: undefined, path: "local.flac" },
    { ...row, meta: { TotalTime: "299" } },
    { ...row, remote: true },
  ])
    assert.equal(c.resolve(t), t);
});

test("browse-only grants, replaced indexes, incomplete pages and leaving are never load permissions", () => {
  const c = new RoomCopies();
  const asked = [];
  const ask = () =>
    c.request(async (owner) => {
      asked.push(owner);
    });
  c.index({ ...grant, lists: [{ dj: false }] }, "DJ");
  ask();
  assert.deepEqual(asked, []);
  c.index({ ...grant, more: true }, "DJ");
  ask();
  assert.deepEqual(asked, []);
  c.index({ ...grant, offset: 1 }, "DJ");
  ask();
  ask();
  assert.deepEqual(asked, ["host"]);
  assert.ok(!c.accept({ ...page, page: { ...page.page, next: 128 } }));
  assert.equal(c.resolve(row), row);
  assert.ok(!c.accept(page));
  assert.ok(
    c.accept({ ...page, page: { ...page.page, offset: 128, rows: [] } }),
  );
  const held = c.resolve(row);
  assert.equal(borrowedCopy(held).file, remoteId);
  c.index({ ...grant, revision: 8 }, "DJ");
  assert.equal(c.resolve(held), row);
  ask();
  assert.equal(c.accept(page), false);
  c.forget("host");
  assert.equal(c.resolve(held), row);
});

test("losing an owner falls back to another permitted copy and then to the original link", () => {
  const c = populate();
  c.index({ ...grant, owner: "dj-2" }, "Other");
  c.request(async () => {});
  c.accept({ ...page, owner: "dj-2" });
  const held = c.resolve(row);
  c.forget("host");
  assert.equal(sharedOrigin(c.resolve(held)).owner, "dj-2");
  c.clear();
  assert.equal(c.resolve(held), row);
});

test("a DJ leaving keeps the exact playlist row available to another permitted copy", () => {
  const c = new RoomCopies();
  const id = "c".repeat(64);
  const names = new Map([
    ["host", "Host"],
    ["dj-2", "Guest"],
  ]);
  const track = {
    id,
    title: "Test",
    roomContribution: true,
    away: "device",
    unavailable: "Waiting for a shared copy",
    listRow: { index: 4, row: "kept-row" },
  };
  c.updateExact({ [id]: "host" }, names);
  const held = c.resolve(track);
  assert.equal(sharedOrigin(held).owner, "host");
  assert.equal(borrowedCopy(held).file, id);
  c.forget("host");
  assert.equal(c.resolve(held), track);
  c.updateExact({ ["b".repeat(64)]: "dj-2" }, names);
  assert.equal(c.resolve(track), track);
  c.updateExact({ [id]: "dj-2" }, names);
  const next = c.resolve(held);
  assert.equal(sharedOrigin(next).owner, "dj-2");
  assert.equal(next.listRow, track.listRow);
  const locked = { ...track, privateTrack: true };
  assert.equal(c.resolve(locked), locked);
  c.clear();
  assert.equal(c.resolve(next), track);
});
