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
const populate = (offer = page) => {
  const c = new RoomCopies();
  c.index(grant, "DJ");
  c.request(async () => {});
  assert.ok(c.accept(offer));
  return c;
};

const recording = {
  title: "Signal",
  artist: "North, South",
  mix: "Club Mix",
  ms: 170420,
  isrc: "ZZABC1600123",
  tidal: "461",
  spotify: "x".repeat(22),
};
const music = {
  id: "ref:tidal:461",
  unavailable: "Missing",
  title: "Signal (Club Mix)",
  artist: "South; North",
  meta: { TotalTime: "171.2", ISRC: "ZZ-ABC-16-00123" },
};
const withCredits = (...items) =>
  populate({
    ...page,
    page: {
      ...page.page,
      rows: items.map((recording, i) => ({
        number: 0,
        seconds: Math.round(recording.ms / 1000),
        id: (i + 1).toString().repeat(64),
        recording,
      })),
    },
  });
test("shared libraries and specific shared playlists can fill a missing file, export or linked row", () => {
  const c = withCredits(recording);
  const file = "1".repeat(64);
  for (const song of [
    music,
    { ...music, id: "ref:spotify:" + recording.spotify },
    { ...music, id: "waiting:07", meta: { TotalTime: "170.3" } },
    {
      ...music,
      id: "rb:5",
      nativeRow: "rb:5",
      meta: { Location: "tidal:track:461" },
    },
    { ...music, id: file, away: "another" },
    { ...music, id: "rb:2", fileId: file },
  ]) {
    const resolved = c.resolve(song);
    assert.equal(resolved.id, song.id);
    assert.equal(borrowedCopy(resolved)?.file, file);
    assert.equal(sharedOrigin(resolved)?.owner, "host");
    c.index(grant, "DJ");
    assert.equal(c.resolve(resolved), song);
    c.request(async () => {});
    c.accept({
      ...page,
      page: {
        ...page.page,
        rows: [{ number: 0, seconds: 170, id: file, recording }],
      },
    });
  }
});
test("matching requires a unique version, honors all private flags and keeps local and Vault copies", () => {
  const c = withCredits(recording);
  for (const change of [
    { title: "Signal" },
    { artist: "Northern", id: "waiting:1", meta: { TotalTime: "170" } },
    { id: "ref:tidal:938" },
    { beatport: { id: "22", state: "separate" } },
    { fileId: "5".repeat(64) },
    { meta: { ISRC: "ZZABC1600124" } },
    { meta: { TotalTime: "173" } },
    { privateTrack: true },
    { privateList: true },
    { inheritedLock: true },
    { lockReason: "private" },
    { vaultEntry: "mine" },
    { unavailable: undefined },
    { remote: true },
    { id: "waiting:1", meta: {} },
    { id: "waiting:1", artist: "", meta: { TotalTime: "170" } },
  ]) {
    const song = { ...music, ...change };
    assert.equal(c.resolve(song), song, JSON.stringify(change));
  }
  // What the room has is already here. A friend's Vault comes after it.
  const cloud = { ...music, unavailable: undefined, friendPlay: {} };
  assert.equal(c.resolve(cloud).friendPlay, undefined);
  assert.equal(c.resolve(cloud).remote, true);
  assert.equal(originalRow(c.resolve(cloud)), cloud);
  const weak = { ...music, id: "waiting:1", meta: { TotalTime: "171" } };
  for (const change of [
    { artist: "North" },
    { artist: "South & Guest" },
    { id: "ref:beatport:22" },
  ])
    assert.equal(
      borrowedCopy(c.resolve({ ...weak, ...change }))?.file,
      "1".repeat(64),
      JSON.stringify(change),
    );
  assert.equal(
    borrowedCopy(
      withCredits(recording, { ...recording, ms: 171200 }).resolve(weak),
    )?.file,
    "2".repeat(64),
    "the nearest length",
  );
  assert.equal(withCredits({ ...recording, ms: 0 }).resolve(weak), weak);
  for (const change of [{ privateList: true }, { inheritedLock: true }]) {
    const bp = { ...row, ...change };
    assert.equal(populate().resolve(bp), bp);
  }
});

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
