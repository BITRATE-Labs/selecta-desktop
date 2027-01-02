import test from "node:test";
const { AbortController } = globalThis;
import assert from "node:assert/strict";
import {
  checkedTracks,
  missingTracks,
  findFriendCopies,
  loadFailed,
} from "../src/friend-vault.ts";
import { checkSharing, nothingTold } from "../src/friend-check.ts";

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
const access = {
  enabled: true,
  version: 1,
  turn: 0,
  revision: 1,
  formats: ["wav"],
};
const player = { formats: ["wav"], maxBytes: 9 };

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

function service() {
  const sent = [];
  const client = {
    member: "me",
    player,
    async request(op, body) {
      assert.equal(op, "tracks");
      if (client.down) throw Error("offline");
      const { unlocked } = body;
      const empty = ![...body.locked, ...body.tracks, ...unlocked].length;
      if (empty) client.confirmed = (client.confirmed ?? 0) + 1;
      else if (unlocked.length) sent.push({ unlocked });
      else sent.push([body.locked, body.tracks.map((t) => t.fileSha)]);
      // Carried out, but the connection breaks before the answer.
      if (client.silent) throw Error("offline");
      const said = [...body.locked, ...body.tracks.map((t) => t.fileSha)];
      const { refuses = [], closes = [] } = client;
      return {
        version: body.version,
        turn: body.turn + 1,
        held: client.held && body.tracks.length ? true : undefined,
        skipped: [
          ...said.filter((id) => refuses.includes(id)),
          ...(body.locked.length ? closes : []),
        ],
      };
    },
  };
  return { client, sent, take: () => sent.splice(0) };
}

test("a lock is sent at once, alone and only for a file in the Vault", async () => {
  const songs = [local(1), local(2), local(3)];
  const { client, take } = service();
  const job = {
    client,
    access,
    signal,
    told: nothingTold(),
    paused: false,
    remember() {},
    read: async () => ({ complete: true, folders: folders(songs) }),
  };
  await checkSharing({ ...job, lib: library(songs) });
  assert.deepEqual(take(), [[[], songs.map((s) => s.id)]]);
  await checkSharing({ ...job, lib: library(songs) });
  assert.deepEqual(take(), []);

  const locked = library(songs, {
    private_tracks: [file(2), file(9)],
    selecta_vault: songs.map((s) => s.id),
  });
  const read = async () => {
    throw Error("A lock must not wait for the folders");
  };
  await checkSharing({ ...job, lib: locked, read, paused: true });
  assert.deepEqual(take(), [[[file(2)], []]]);
  await checkSharing({ ...job, lib: library(songs) });
  assert.deepEqual(take(), [[[], [file(2)]]]);
  await checkSharing({
    ...job,
    lib: locked,
    access: { ...access, formats: undefined },
  });
  await checkSharing({
    ...job,
    lib: locked,
    access: { ...access, enabled: false },
  });
  assert.deepEqual(take(), [[[file(2)], []]]);
  // An older app on another computer shares its list. Only the locks of this
  // one change, and the rest waits for it.
  const held = { ...access, held: true };
  client.held = true;
  const more = library(songs, { ...locked.catalog, private_tracks: [file(3)] });
  const unlocked = [file(2)];
  for (const sent of [[[[file(3)], []], { unlocked }], []]) {
    await checkSharing({ ...job, lib: more, access: held });
    assert.deepEqual(take(), sent);
  }
  client.held = false;
  await checkSharing({ ...job, lib: more });
  assert.deepEqual(take(), [[[], [file(2)]]]);
});

/** A desktop that shares these tracks, and what its next checks send. */
async function sharing(songs, shelf = folders(songs)) {
  const { client, take } = service();
  const job = { client, access, signal, told: nothingTold(), paused: false };
  const state = { shelf, proof: "" };
  const check = async (locked = [], change = {}) => {
    const lib = library(songs, {
      private_tracks: locked,
      selecta_vault: state.shelf[0].entries.map((e) => e.id),
    });
    const { proof } = state;
    const read = async () => ({ complete: true, folders: state.shelf });
    const remember = (text) => (state.proof = text);
    Object.assign(job, change);
    await checkSharing({ ...job, lib, proof, read, remember });
    return take();
  };
  assert.equal((await check()).length, 1);
  return { client, take, check, state };
}

test("a private row without a known file closes everything it could be, until it is known", async () => {
  // The first is open here, the second is the private row, and the third is
  // only on another computer. One more was added on the website.
  const songs = [local(1)];
  const shelf = folders([1, 2, 3, 4].map(local));
  Object.assign(shelf[0].entries[3], {
    here: false,
    credit: { title: "Elsewhere", artist: "Test Player" },
  });
  const { client, take } = service();
  const told = nothingTold();
  const check = (catalog, state = {}, extra = {}) =>
    checkSharing({
      ...{ client, signal, told, paused: false, remember() {} },
      access: { ...access, ...state },
      lib: library(songs, { private_lists: ["l"], ...catalog }),
      read: async () => ({ complete: true, folders: shelf }),
      ...extra,
    });
  const row = { private_from: { "rb:2": "l" }, unread_lists: ["l"] };
  const closed = [[file(2), file(3), file(4)], []];
  const selecta_vault = shelf[0].entries.map((e) => e.id);
  // Paused work still closes them, and so does sharing that is off.
  const fresh = { told: nothingTold(), paused: true };
  await check({ ...row, selecta_vault }, {}, fresh);
  assert.deepEqual(take(), [closed]);
  await check(row, { enabled: false }, { told: nothingTold() });
  assert.deepEqual(take(), [closed]);
  await check(row);
  await check(row);
  assert.deepEqual(take(), [closed, [[], [file(1)]]]);
  // The second stays closed, and the third isn't here to be opened.
  const known = { private_from: { "rb:2": "l", [file(2)]: "rb:2" } };
  await check(known);
  await check(known);
  assert.deepEqual(take(), [{ unlocked: [file(3)] }, [[], [file(4)]]]);
});

test("a computer takes back a lock on a file it doesn't have, also after a restart", async () => {
  const songs = [local(1), { ...local(2), title: "" }];
  const { client, take } = service();
  let proof;
  const check = (locked, { locks, ...extra } = {}) =>
    checkSharing({
      ...{ client, signal, proof, told: nothingTold(), paused: false },
      access: { ...access, locks },
      lib: library(songs, { private_tracks: locked }),
      read: async () => ({
        complete: true,
        folders: folders([1, 2, 3].map(local)),
      }),
      remember: (text) => (proof = text),
      ...extra,
    });
  // Nobody asks without a lock.
  await check([]);
  assert.deepEqual(take(), [[[], [file(1)]]]);
  await check([file(2), file(3)], { locks: true });
  const lock = [[file(2), file(3)], []];
  assert.deepEqual(take(), [lock, [[], [file(1)]]]);
  // The second would be open under its old names.
  const lift = { unlocked: [file(3)] };
  await check([], { locks: true });
  assert.deepEqual(take(), [lift, [[], [file(1)]]]);
  await check([], { locks: true });
  assert.deepEqual(take(), []);
  // Beside an older app's list this opens nothing.
  const told = nothingTold();
  await check([file(1)], { told, locks: true, paused: true });
  take();
  await check([], { told, access: { ...access, held: true } });
  assert.deepEqual(take(), [{ unlocked: [file(1), file(3)] }]);
});

test("a lock follows an opening that got no answer", async () => {
  const { client, take, check } = await sharing([local(1), local(2)]);
  await check([file(1)]);
  client.silent = true;
  await assert.rejects(check());
  assert.deepEqual(take(), [[[], [file(1)]]]);
  // A lock without an answer isn't known either.
  await assert.rejects(check([file(1)]));
  assert.deepEqual(take(), [[[file(1)], []]]);
  client.silent = false;
  assert.deepEqual(await check([file(1)]), [[[file(1)], []]]);
  assert.deepEqual(await check([file(1)]), []);
  assert.deepEqual(await check(), [[[], [file(1)]]]);
});

test("a file in two folders is said once", async () => {
  const songs = [local(1)];
  const twice = [...folders(songs), { ...folders(songs)[0], name: "Uploads" }];
  twice[1].entries = [{ entry: "e9", id: file(1) }];
  const { check } = await sharing(songs, twice);
  assert.deepEqual(await check(), []);
  assert.deepEqual(await check(), []);
});

test("a track that left the Vault is said again when it is back", async () => {
  const songs = [local(1), local(2)];
  const { check, state } = await sharing(songs);
  const { shelf } = state;
  state.shelf = [{ ...shelf[0], entries: shelf[0].entries.slice(1) }];
  assert.deepEqual(await check(), []);
  state.shelf = shelf;
  assert.deepEqual(await check(), [[[], [file(1)]]]);
});

test("a check that stops at a lock leaves no proof that the track is open", async () => {
  const songs = [local(1), local(2)];
  const { check } = await sharing(songs);
  const restarted = () => ({ told: nothingTold() });
  assert.deepEqual(await check([], restarted()), []);
  await check([file(1)], { paused: true });
  const again = await check([], { ...restarted(), paused: false });
  assert.deepEqual(again, [[[], songs.map((s) => s.id)]]);
  assert.deepEqual(await check([], restarted()), []);
});

test("a running app says everything once a week, and that it still looks every few hours", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1e12 });
  const { client, check } = await sharing([local(1)]);
  for (let hour = 0; hour < 7 * 24; hour += 4) {
    t.mock.timers.tick(4 * 3600_000);
    assert.deepEqual(await check(), []);
  }
  assert.equal(client.confirmed, 21);
  t.mock.timers.tick(1);
  assert.deepEqual(await check(), [[[], [file(1)]]]);
});

test("the first check of a new sign-in says every lock, whatever was said before", async () => {
  const songs = [local(1), local(2), local(3)];
  const { client, take } = service();
  let proof;
  const first = (extra = {}) =>
    checkSharing({
      client,
      access,
      signal,
      proof,
      told: nothingTold(),
      paused: false,
      // Signing out emptied the Vault list of the catalog.
      lib: library(songs, { private_tracks: [file(2)], selecta_vault: [] }),
      read: async () => ({ complete: true, folders: folders(songs) }),
      remember: (text) => (proof = text),
      ...extra,
    });
  await first();
  assert.deepEqual(take(), [
    [[file(2)], []],
    [[], [file(1), file(3)]],
  ]);
  await first();
  assert.deepEqual(take(), [[[file(2)], []]]);
  // That lock closed another encoding, which was open before.
  client.closes = [file(3)];
  await first();
  assert.deepEqual(take(), [
    [[file(2)], []],
    [[], [file(3)]],
  ]);
  await first({ paused: true });
  assert.deepEqual(take(), [[[file(2)], []]]);
});

test("the tracks after a new version are said in that version", async () => {
  const songs = Array.from({ length: 51 }, (_, i) => local(i + 1));
  const { client, take } = service();
  const versions = [];
  const { request } = client;
  client.request = async (op, args) => {
    versions.push(args.version);
    return { ...(await request(op, args)), version: 2 };
  };
  const job = {
    client,
    signal,
    told: nothingTold(),
    paused: false,
    lib: library(songs),
    remember() {},
    read: async () => ({ complete: true, folders: folders(songs) }),
  };
  await checkSharing({ ...job, access });
  assert.deepEqual(versions, [1, 2]);
  take();
  // The access read before the first answer, and the one read after it.
  await checkSharing({ ...job, access });
  await checkSharing({ ...job, access: { ...access, version: 2 } });
  assert.deepEqual(take(), []);
});

test("what the service didn't take as it was said is said again", async () => {
  const songs = [local(1), local(2), local(3)];
  const { client, take } = service();
  const proofs = [];
  const job = {
    client,
    access,
    signal,
    told: nothingTold(),
    paused: false,
    remember: (proof) => proofs.push(proof),
    read: async () => ({ complete: true, folders: folders(songs) }),
  };
  await checkSharing({ ...job, lib: library(songs) });
  take();
  // The lock wasn't kept, and it closed another encoding that is open.
  client.refuses = [file(2)];
  client.closes = [file(3)];
  const locked = library(songs, {
    private_tracks: [file(2)],
    selecta_vault: songs.map((s) => s.id),
  });
  await checkSharing({ ...job, lib: locked });
  assert.deepEqual(take(), [
    [[file(2)], []],
    [[file(2)], []],
    [[], [file(3)]],
  ]);
  // A track that another computer locks is said again after a restart, and
  // nothing else is. The week still counts from the time all was said.
  client.closes = [];
  client.refuses = [file(3)];
  proofs.length = 0;
  const state = { told: nothingTold() };
  await checkSharing({ ...job, lib: library(songs), ...state });
  assert.deepEqual(take(), [[[], songs.map((s) => s.id)]]);
  // Later checks of the same run don't forget that it was refused.
  await checkSharing({ ...job, lib: library(songs), ...state });
  assert.deepEqual(take(), []);
  const proof = proofs.at(-1).replace(/ \d+/, (at) => " " + (at - 1000));
  const restart = async () => {
    const again = { lib: library(songs), told: nothingTold(), proof };
    await checkSharing({ ...job, ...again });
    return take();
  };
  assert.deepEqual(await restart(), [[[], [file(3)]]]);
  assert.equal(proofs.at(-1), proof);
  client.refuses = [];
  assert.deepEqual(await restart(), [[[], [file(3)]]]);
  assert.equal(proofs.at(-1), proof.split(" ", 2).join(" "));
});

test("only changes are sent, and nothing that is merely absent is taken back", async () => {
  const songs = Array.from({ length: 51 }, (_, i) => local(i + 1));
  const { client, take } = service();
  let proof;
  const check = (rows, extra = {}) =>
    checkSharing({
      client,
      access,
      signal,
      proof,
      paused: false,
      lib: library(rows),
      read: async () => ({ complete: true, folders: folders(songs) }),
      remember: (text) => (proof = text),
      ...extra,
    });
  const state = { told: nothingTold() };
  await check(songs, state);
  assert.deepEqual(
    take().map(([, tracks]) => tracks.length),
    [48, 3],
  );
  // One edit, one file whose drive is away, and one connection that drops.
  const edited = songs.slice(1);
  edited[0] = { ...edited[0], title: "Edited" };
  client.down = true;
  await assert.rejects(check(edited, state));
  client.down = false;
  await check(edited, state);
  assert.deepEqual(take(), [[[], [file(2)]]]);
  // Quiet after a restart, whole again a week later or when sharing restarted.
  await check(edited, { told: nothingTold() });
  assert.deepEqual(take(), []);
  proof = proof.split(" ")[0] + " " + (Date.now() - 8 * 24 * 3600_000);
  await check(edited, { told: nothingTold() });
  assert.equal(take().length, 2);
  await check(edited, { ...state, access: { ...access, version: 2 } });
  assert.equal(take().length, 2);
});

test("a track added on the website is open by the names it has there", () => {
  const credit = { title: "Web", artist: "Test Player", durationMs: 1000 };
  const entry = { entry: "w", id: file(7), here: false, credit };
  const shelf = [{ owner: null, name: "Uploads", entries: [entry] }];
  assert.deepEqual(checkedTracks(library([]), shelf), [
    { ...credit, entryId: "w", fileSha: file(7) },
  ]);
  const locked = library([], { private_tracks: [file(7)] });
  assert.deepEqual(checkedTracks(locked, shelf), []);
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
    "rb:4",
    "pc:1:rb:5",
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
  rows[8].nativeRow = "rb:4";
  rows[8].meta.BeatportState = "separate";
  rows[9].away = "pc:1";
  const missing = missingTracks(
    library(rows, {
      playlists: [{ key: "p", ids: [ref, ref, rows[1].id, file(9), file(10)] }],
      linked: {
        lists: [
          { key: "link", ids: ["rb:1", "rb:2", "rb:3", "rb:4", "pc:1:rb:5"] },
        ],
      },
    }),
  );
  // "rb:2" is a file that is gone, known only by its names.
  assert.deepEqual([...missing.keys()], [ref, "rb:1", "rb:2", file(9), "rb:3"]);
  assert.deepEqual(missing.get(ref), {
    artist: "Fixture",
    title: "Test (Club)",
    spotify: ref.slice(12),
  });
  assert.deepEqual(missing.get(file(9)), { fileSha: file(9) });
  const calls = [];
  const client = {
    player,
    async request(op, { ownerId, references, player: asked }) {
      assert.equal(asked, player);
      calls.push([op, ownerId, references.length]);
      if (ownerId === "b") return ["x", null, null, null, null];
      return ["y", null, null, "z"];
    },
  };
  const friends = ["off", "matches", "browse"].map((incoming, i) => ({
    incoming,
    memberId: "abc"[i],
    displayName: "abc"[i],
  }));
  const answers = new Map();
  const find = async (now, people = friends) =>
    findFriendCopies(
      client,
      { friends: people, formats: ["wav"] },
      missing,
      signal,
      answers,
      now,
    );
  const result = await find(0);
  const asked = [
    ["match", "b", 5],
    ["match", "c", 4],
  ];
  assert.deepEqual(calls, asked);
  assert.deepEqual(await find(599_999), result);
  assert.deepEqual(calls, asked);
  // The friend opened a track, so an earlier "no" is asked again.
  const newer = friends.map((f) => ({ ...f, changed: 5 }));
  await find(1, newer);
  assert.deepEqual(calls, [...asked, ...asked]);
  await find(600_001, newer);
  assert.equal(calls.length, 6);
  assert.equal(result.rows.get("rb:3").target.copyId, "z");
  assert.equal(result.rows.get(ref).target.copyId, "x");
  assert.deepEqual(result.rows.get("rb:1").target, {
    ownerId: "c",
    copyId: "y",
    reference: missing.get("rb:1"),
  });
  assert.deepEqual([result.problems.size, result.again], [0, false]);
});

test("one request that fails hides no match, and a row says why it has none", async () => {
  const wanted = Array.from({ length: 60 }, (_, i) => ({ title: "T" + i }));
  const missing = new Map(wanted.map((ref, i) => ["r" + i, ref]));
  const friend = { memberId: "b", incoming: "matches", displayName: "B" };
  const other = { memberId: "c", incoming: "matches", displayName: "C" };
  const answers = new Map();
  let fails = () => false;
  const client = {
    player,
    async request(op, { ownerId, references }) {
      if (fails(ownerId, references)) throw Error("offline");
      return references.map(({ title }) =>
        ownerId === "b" && title !== "T59" ? "b" + title : null,
      );
    },
  };
  const find = (now, friends = [friend]) =>
    findFriendCopies(client, { friends }, missing, signal, answers, now);
  fails = (_, refs) => refs[0].title === "T48";
  const half = await find(0);
  assert.deepEqual(
    [half.rows.size, half.problems.size, half.again],
    [48, 12, true],
  );
  assert.match(half.problems.get("r50"), /check B’s Vault/);
  fails = () => false;
  const whole = await find(1);
  assert.deepEqual(
    [whole.rows.size, whole.problems.size, whole.again],
    [59, 0, false],
  );
  // Nobody answers after the answers ran out. The matches stay.
  fails = () => true;
  const later = await find(700_000);
  assert.deepEqual([later.rows.size, later.again], [59, true]);
  assert.deepEqual([...later.problems.keys()], []);

  // A copy that could not be loaded says so, until somebody else has one.
  fails = () => false;
  await find(700_001);
  loadFailed(answers, friend, later.rows.get("r1").target);
  const failed = await find(700_002);
  assert.equal(failed.rows.has("r1"), false);
  assert.match(failed.problems.get("r1"), /load from B’s Vault/);
  const both = { ...client };
  both.request = async (op, { ownerId, references }) =>
    ownerId === "c"
      ? references.map(() => "c")
      : client.request(op, { ownerId, references });
  const shared = await findFriendCopies(
    both,
    { friends: [friend, other] },
    missing,
    signal,
    answers,
    700_003,
  );
  assert.equal(shared.rows.get("r1").target.ownerId, "c");
  assert.equal(shared.problems.size, 0);
});
