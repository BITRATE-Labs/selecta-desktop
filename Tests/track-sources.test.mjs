import test from "node:test";
import assert from "node:assert/strict";
import { SessionLoads } from "../src/session-loads.ts";
import { stillOffered, missingTracks } from "../src/friend-vault.ts";
import { cloudReference } from "../src/playable-sources.ts";
import { decorate } from "../src/library-catalog.ts";
import { missingHistory } from "../src/friend-vault.ts";
import {
  canOffer,
  historyTracks,
  inCollection,
  sourceAccess,
  sourceIndex,
  vaultIndex,
  withCloudTracks,
} from "../src/playable-sources.ts";
const a = "1".repeat(64),
  b = "2".repeat(64);
test("A saved playlist keeps a reference, and reopening it requires a current grant", async () => {
  const grant = {
    target: { copyId: "example", ownerId: "member" },
    from: "Guest",
  };
  const permissions = (incoming) => ({
    friends: [{ memberId: "member", incoming }],
  });
  assert.equal(stillOffered(permissions("browse"), grant), true);
  assert.equal(stillOffered(permissions("matches"), grant), false);
  const match = {
    ...grant,
    target: { ...grant.target, reference: { fileSha: a } },
  };
  assert.equal(stillOffered(permissions("matches"), match), true);
  assert.equal(stillOffered(permissions("off"), match), false);
  assert.equal(stillOffered(undefined, match), false);
  const offered = song("friend:example", { friendPlay: grant });
  const id = await cloudReference(offered, offered.id);
  assert.match(id, /^waiting:[a-f0-9]{16}$/);
  assert.equal(id, await cloudReference(offered, offered.id));
  const lib = decorate({
    demos: [],
    songs: [],
    catalog: {
      local: {},
      playlists: [{ key: "edits", name: "Edits", ids: [id, a] }],
      playlist_references: {
        [id]: {
          title: "Example (Rework)",
          artist: "Test Ensemble",
          seconds: "61",
          from: "",
        },
        [a]: { title: "Owned", from: "" },
      },
    },
  });
  assert.equal(lib.songs[0].friendPlay, undefined);
  assert.ok(lib.songs[0].unavailable);
  assert.equal(missingTracks(lib).get(id).title, "Example (Rework)");
  assert.equal(
    withCloudTracks(lib, vaultIndex(folders)).songs[1].vaultEntry,
    "entry",
  );
});
const song = (id, extra = {}) => ({
  id,
  artist: "Test Ensemble",
  title: "Example (Rework)",
  key: "3A",
  path: "music.flac",
  meta: { TotalTime: "61" },
  marks: { bpm: 122 },
  ...extra,
});
const credit = (dj) => ({
  title: "Example (Rework)",
  artist: "Test Ensemble",
  key: "3A",
  frames: 48000 * 61,
  dj,
});
const deck = (id, rev = 1) => ({
  id,
  rev,
  length: 48000 * 61,
  playing: false,
  starts: 0,
});
const entry = {
  entry: "entry",
  file: "file",
  id: a,
  name: "music.flac",
  credit: {
    artist: "Test Ensemble",
    title: "Example (Rework)",
    durationMs: 61000,
  },
};
const folders = [
  { owner: "Group", entries: [{ ...entry, entry: "shared" }] },
  { owner: null, entries: [entry] },
];
const index = (...songs) => sourceIndex(new Map(songs.map((s) => [s.id, s])));
test("One session survives joining, hosting, reconnecting, leaving and later loading the same file", () => {
  const log = new SessionLoads();
  const local = deck("device");
  const { key } = log.observe([local], "solo", "first");
  log.observe([deck("device", 7), deck(a)], "friend", "second", (i) =>
    i === 1 ? credit("Guest") : undefined,
  );
  assert.equal(
    log.observe([deck("device", 7), deck(a)], "friend", "second"),
    undefined,
  );
  log.observe([deck(b), deck(a)], "host", "third", () => credit("Host"));
  log.observe([], "solo");
  log.observe([deck(a)], "solo");
  assert.equal(log.current.key, key);
  assert.deepEqual(log.current.ids, ["device", a, b, a]);
  assert.deepEqual(log.current.takes, ["first", "second", "third"]);
  const result = historyTracks(log.current, key, index(song(a), song(b)));
  assert.deepEqual(
    result.tracks.map((r) => r.historyDJ),
    [undefined, "Guest", "Host", undefined],
  );
  assert.deepEqual(
    result.tracks.map((r) => r.listRow.index),
    [0, 1, 2, 3],
  );
});
test("Metadata arriving a frame late fills the original occurrence and masked rows never resolve", () => {
  const log = new SessionLoads();
  const before = log.observe([deck(a)], "host");
  const row = log.observe([deck(a)], "host", undefined, () => ({
    ...credit("Guest"),
    masked: true,
  }));
  assert.equal(before.ids[0], a);
  assert.equal(row.ids.length, 1);
  assert.doesNotMatch(JSON.stringify(row), new RegExp(a + "|Ensemble|Rework"));
  const view = historyTracks(row, row.key, index(song(a)));
  assert.equal(view.tracks[0].title, "Private track");
  assert.equal(missingHistory(view.tracks).size, 0);
});
test("An ephemeral friend playback leaves only a reference, never an active playback permission", () => {
  const log = new SessionLoads();
  const row = log.observe([deck("temporary")], "solo", undefined, () => ({
    ...credit(),
    reference: "friend:browsed",
  }));
  assert.deepEqual(row.ids, ["friend:browsed"]);
  assert.doesNotMatch(JSON.stringify(row), /temporary|friendPlay/);
  const view = historyTracks(row, row.key, index());
  assert.ok(view.tracks[0].unavailable);
  assert.equal(
    missingHistory(view.tracks).get("friend:browsed").durationMs,
    61000,
  );
  const exact = historyTracks(
    { ids: [a, b], details: { 1: { ...credit(), masked: true } } },
    "session",
    index(),
  );
  assert.deepEqual([...missingHistory(exact.tracks)], [[a, { fileSha: a }]]);
});
test("A Vault-only file is discoverable across views. Prefer the owner's entry and then an exact local file", () => {
  const cloud = withCloudTracks({ songs: [] }, vaultIndex(folders));
  assert.equal(cloud.songs.length, 1);
  assert.equal(cloud.songs[0].vaultEntry, "entry");
  assert.equal(inCollection(cloud.songs[0]), true);
  assert.equal(index(...cloud.songs)(a).vaultEntry, "entry");
  const library = { songs: [song(a)] };
  assert.equal(withCloudTracks(library, vaultIndex(folders)), library);
  assert.equal(
    index(cloud.songs[0], song("bound", { fileId: a }))(a).id,
    "bound",
  );
  const missing = song("ref", { unavailable: "Missing", fileId: a });
  const filled = withCloudTracks({ songs: [missing] }, vaultIndex(folders))
    .songs[0];
  assert.equal(filled.id, "ref");
  assert.equal(filled.fileId, a);
  assert.equal(filled.vaultEntry, "entry");
  assert.ok(missing.unavailable);
  assert.ok(!filled.unavailable);
});
test("A permission to listen never implies permission to keep or reshare the track", () => {
  for (const s of [
    song(a, { friendPlay: {} }),
    song(b, { vaultEntry: "private" }),
    song("m", { remote: true }),
  ]) {
    const access = sourceAccess(s);
    assert.equal(access.canPlay, true);
    assert.equal(access.onDevice, false);
    assert.equal(access.canShare, false);
    assert.equal(access.canKeep, false);
  }
  assert.equal(sourceAccess(song(a, { privateTrack: true })).canShare, false);
  assert.equal(sourceAccess(song(a)).canShare, true);
  assert.equal(
    sourceAccess(song(a, { unavailable: "no longer available" })).canPlay,
    false,
  );
});
test("Only a local file can initiate a new sign-in for a direct share", () => {
  const own = song(a);
  assert.equal(canOffer(own, false), true);
  const stored = song(b, { vaultEntry: "entry", vaultShareable: true });
  assert.equal(canOffer(stored), true);
  assert.equal(canOffer(stored, false), false);
  for (const denied of [
    { room_row: "occurrence" },
    { room_row: "" },
    { roomContribution: true },
    { supplier: "" },
    { supplier: "guest" },
    { away: "" },
    { friendPlay: {} },
    { privateTrack: true },
    { privateList: true },
    { inheritedLock: true },
    { lockReason: "playlist" },
    { unavailable: "missing" },
  ]) {
    assert.equal(canOffer({ ...own, ...denied }, false), false);
    assert.equal(canOffer({ ...own, ...denied }), false);
  }
  for (const supplier of ["", "guest"]) {
    const access = sourceAccess({ ...own, supplier });
    assert.equal(access.canKeep, false);
    assert.equal(access.canShare, false);
  }
});
test("History uses one corroborated edition, respects mix names and leaves ambiguous matches alone", () => {
  const candidate = song("match");
  assert.equal(index(candidate)(a, credit("Guest")), candidate);
  assert.equal(index(candidate, song("other"))(a, credit()), undefined);
  assert.equal(index(song(a, { privateList: true }))(b, credit()), undefined);
  assert.equal(
    index(song("short", { meta: { TotalTime: "55" } }))(b, credit()),
    undefined,
  );
  assert.equal(
    index(song("original", { title: "Example" }))(a, credit()),
    undefined,
  );
  assert.equal(
    index(
      song("tagged", {
        title: "Example",
        meta: { Mix: "Rework", TotalTime: "61" },
      }),
    )(a, credit()).id,
    "tagged",
  );
  assert.equal(index(song(b))(b, { ...credit(), masked: true }), undefined);
});
