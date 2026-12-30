import test from "node:test";
const { AbortController } = globalThis;
import assert from "node:assert/strict";
import {
  checkedTracks,
  missingTracks,
  findFriendCopies,
  publishCopies,
  fingerprint,
} from "../src/friend-vault.ts";
import { checkSharing } from "../src/friend-check.ts";

const file = (n) => n.toString(16).padStart(64, "0");
const local = (i) => ({
  id: file(i),
  title: "Fixture " + i,
  artist: "Test Player",
  path: "local.wav",
});
const library = (songs, catalog = {}) => ({
  songs,
  demos: [],
  catalog: { playlists: [], ...catalog },
});
const folders = (songs) => [
  {
    owner: null,
    name: "Selecta",
    entries: songs.map(({ id }, i) => ({ entry: "e" + i, id })),
  },
];
const signal = new AbortController().signal;
const access = { enabled: true, version: 1, revision: 1, index: null };

test("require a local checked copy and exclude bundled, remote, private and inherited files", () => {
  const songs = Array.from({ length: 16 }, (_, i) => local(i));
  const fields = [
    "privateList",
    "privateTrack",
    "inheritedLock",
    "unavailable",
    "away",
    "remote",
    "friendPlay",
    "vaultEntry",
    "roomContribution",
  ];
  fields.forEach((key, i) => {
    songs[1 + i][key] = true;
  });
  songs[10].path = "";
  songs[11].artist = "Unknown artist";
  songs[12].artist = "\u202eHidden";
  const lib = { ...library(songs), demos: [file(13)], practice: [file(14)] };
  const shelf = folders(songs);
  assert.deepEqual(checkedTracks(lib, shelf), [
    {
      entryId: "e15",
      fileSha: file(15),
      title: songs[15].title,
      artist: songs[15].artist,
    },
  ]);
  assert.deepEqual(checkedTracks({ songs }, shelf), []);
  assert.deepEqual(
    checkedTracks(lib, [
      {
        ...shelf[0],
        entries: shelf[0].entries.map((e) => ({ ...e, here: false })),
      },
    ]),
    [],
  );
  assert.deepEqual(checkedTracks(lib, [{ ...shelf[0], owner: "someone" }]), []);
  assert.deepEqual(
    checkedTracks(lib, [{ ...shelf[0], name: "Selecta private / Sets" }]),
    [],
  );
  assert.deepEqual(
    checkedTracks(lib, [{ ...shelf[0], name: "Selecta private" }]),
    [],
  );
});

test("underlying files of linked and late-bound private rows are always withheld", () => {
  const rows = Array.from({ length: 8 }, (_, i) => local(i + 1));
  const lib = library(
    [...rows, { id: "alias", privateTrack: true, fileId: file(8) }],
    {
      linked: { lists: [{ key: "l", ids: ["rb:1", file(2)] }] },
      native_ids: { "rb:1": { id: file(1) } },
      collections: {
        serato: { link: { lists: [{ key: "s", ids: [file(3)] }] } },
      },
      private_lists: ["l", "s", "p"],
      playlists: [{ key: "p", ids: [file(4)] }],
      additions: [{ key: "s", rows: [{ id: file(5) }] }],
      private_tracks: [file(6)],
      private_from: { [file(7)]: "l" },
    },
  );
  assert.deepEqual(checkedTracks(lib, folders(rows)), []);
});

test("a new lock withdraws an existing publication when sync is paused without sending private IDs", async () => {
  const songs = [local(1), local(2)];
  const read = async () => {
    throw Error("A paused sync must not list folders");
  };
  const index = {
    here: true,
    active: true,
    total: 2,
    processed: 2,
    available: 2,
    digest: await fingerprint(checkedTracks(library(songs), folders(songs))),
  };
  const changes = [];
  const job = {
    client: {
      async request(op, body) {
        changes.push({ op, body });
        return { version: 2, processed: 0 };
      },
    },
    access: { ...access, index },
    lib: library(songs, { private_tracks: [file(2)] }),
    signal,
    paused: true,
    read,
  };
  assert.equal(
    await checkSharing({
      ...job,
      access: { ...access, index: { ...index, here: false } },
    }),
    false,
  );
  assert.equal(
    await checkSharing({
      ...job,
      prior: index.digest + (await fingerprint([file(2)])),
    }),
    false,
  );
  assert.equal(await checkSharing({ ...job, prior: index.digest }), true);
  assert.deepEqual(changes, [
    {
      op: "refresh",
      body: {
        expectedRevision: 1,
        expectedVersion: 1,
        digest: await fingerprint([]),
        total: 0,
        offset: 0,
        tracks: [],
      },
    },
  ]);
});

test("a stopped check resumes from the server's offset and a complete one stays quiet", async () => {
  const songs = Array.from({ length: 51 }, (_, i) => local(i + 1));
  const tracks = checkedTracks(library(songs), folders(songs));
  const calls = [];
  const stop = new AbortController();
  const client = {
    async request(op, body) {
      calls.push(body);
      stop.abort();
      return { version: 2, processed: body.offset + body.tracks.length };
    },
  };
  await publishCopies(client, { ...access, enabled: false }, tracks, signal);
  assert.equal(calls.length, 0);
  await assert.rejects(publishCopies(client, access, tracks, stop.signal), {
    name: "AbortError",
  });
  const index = {
    digest: calls[0].digest,
    total: 51,
    here: true,
    active: false,
    processed: 48,
  };
  const state = { ...access, index, version: 2 };
  await publishCopies(client, state, tracks, signal);
  await publishCopies(
    client,
    {
      ...state,
      index: { ...index, processed: 51, active: true, checkedAt: Date.now() },
    },
    tracks,
    signal,
  );
  assert.deepEqual(
    calls.map((c) => [c.offset, c.tracks.length, c.expectedVersion]),
    [
      [0, 48, 1],
      [48, 3, 2],
    ],
  );
});

test("look up only missing nonprivate playlist rows, preserve edits and stop at the first permitted match", async () => {
  const ref = "ref:spotify:AbCdEfGhIjKlMnOpQrStUv";
  const rows = [
    ref,
    "waiting:1234",
    "rb:1",
    "rb:2",
    file(9),
    file(10),
    "waiting:33",
    "rb:3",
  ].map((id) => ({
    id,
    unavailable: "missing",
    title: "Test",
    artist: "Fixture",
    meta: { Mix: "Club" },
  }));
  rows[1].privateTrack = true;
  rows[2].nativeRow = "rb:1";
  rows[2].title = "Second";
  rows[2].meta.SpotifyID = ref.slice(12);
  rows[3].nativeRow = "rb:2";
  rows[3].meta.Location = "unrelated";
  rows[5].vaultEntry = "owned";
  rows[7].nativeRow = "rb:3";
  rows[7].title = "Third";
  rows[7].meta.TIDALID = "123456";
  const missing = missingTracks(
    library(rows, {
      playlists: [{ key: "p", ids: [ref, ref, rows[1].id, file(9), file(10)] }],
      linked: { lists: [{ key: "link", ids: ["rb:1", "rb:2", "rb:3"] }] },
    }),
  );
  assert.deepEqual([...missing.keys()], [ref, "rb:1", file(9), "rb:3"]);
  assert.deepEqual(missing.get(ref), {
    artist: "Fixture",
    title: "Test (Club)",
    spotify: ref.slice(12),
  });
  assert.deepEqual(missing.get(file(9)), { fileSha: file(9) });
  const calls = [];
  const client = {
    async request(op, { ownerId, references }) {
      calls.push([op, ownerId, references.length]);
      return ownerId === "b" ? ["x", null, null, null] : ["y", null, "z"];
    },
  };
  const people = ["off", "matches", "browse"].map((incoming, i) => ({
    incoming,
    memberId: "abc"[i],
  }));
  const answers = new Map();
  const find = (now) =>
    findFriendCopies(client, people, missing, signal, answers, now);
  const result = await find(0);
  const asked = [
    ["match", "b", 4],
    ["match", "c", 3],
  ];
  assert.deepEqual(calls, asked);
  assert.deepEqual(await find(599_999), result);
  assert.deepEqual(calls, asked);
  await find(600_000);
  assert.deepEqual(calls, [...asked, ...asked]);
  assert.equal(result.get("rb:3").target.copyId, "z");
  assert.equal(result.get(ref).target.copyId, "x");
  assert.deepEqual(result.get("rb:1").target, {
    ownerId: "c",
    copyId: "y",
    reference: missing.get("rb:1"),
  });
});
