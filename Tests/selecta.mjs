// node Tests/selecta.mjs · Node 24, offline and independent of Tauri.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  changes,
  downloads,
  survivors,
  readGroups,
  readFriends,
  readViewers,
  findLocal,
  isName,
  localWrite,
  matchLocal,
  newName,
  planSend,
  readPage,
  readPlaylist,
  readVault,
  SelectaError,
  withVault,
} from "../src/selecta-data.ts";

const fixture = (name) =>
  JSON.parse(
    readFileSync(
      new URL("./selecta/" + name + ".json", import.meta.url),
      "utf8",
    ),
  );
const source = fixture("playlist");
const playlist = readPlaylist(source, source.id);
assert.equal(playlist.items[1].title, "Lantern Drift");
assert.equal(playlist.items[1].service, "beatport");
const tracks = [fixture("track-1"), fixture("track-2")];
const local = tracks.map((d) => ({
  id: d.entry.fileSha,
  title: d.presented.title,
  artist: d.presented.artist,
}));
const file = async (id) =>
  structuredClone(tracks.find((d) => d.file._id === id));
const fresh = () => new AbortController().signal;

// A service reference never grants access to the file. A local choice can
// fill that occurrence without fetching a provider URL or changing its order.
const linked = structuredClone(source);
const ref = linked.targets.find((t) => t.platform).platform;
ref.externalRef = "/v4/catalog/tracks/123456/";
const binding = { 123456: local[0].id };
const personal = await matchLocal(
  readPlaylist(linked, source.id),
  local,
  file,
  fresh(),
  undefined,
  binding,
);
assert.equal(personal.rows[1].id, local[0].id);
assert.deepEqual(localWrite(personal, linked, "My links").beatport, binding);
for (const value of [
  "123456",
  "/v4/catalog/tracks/123456/edit",
  "file:///123456",
  "/v4/catalog/tracks/123457/",
]) {
  ref.externalRef = value;
  assert.throws(() => localWrite(personal, linked, "My links"), SelectaError);
  const other = await matchLocal(
    readPlaylist(linked, source.id),
    local,
    file,
    fresh(),
    undefined,
    binding,
  );
  assert(!other.rows[1].id);
}

const page = fixture("playlist-list");
const p1 = readPage({ ...page, isDone: false, continueCursor: "next" });
assert.equal(p1.cursor, "next");
const p2 = readPage(
  {
    ...page,
    page: [
      { ...page.page[0], revision: 9 },
      { ...page.page[0], id: "two" },
    ],
  },
  p1,
);
assert.deepEqual(
  p2.rows.map((r) => [r.id, r.revision]),
  [
    ["playlist-a", 9],
    ["two", 7],
  ],
);
assert.equal(p2.cursor, null);
for (const bad of [
  null,
  { page: [{}], isDone: true },
  { ...page, isDone: false, continueCursor: "next" },
  { ...page, isDone: false, continueCursor: null },
])
  assert.throws(() => readPage(bad, p1), SelectaError);
for (const bad of [
  fixture("playlist-removed"),
  { ...source, id: "other" },
  { ...source, revision: -1 },
  { ...source, itemCount: 4 },
])
  assert.throws(() => readPlaylist(bad, source.id), SelectaError);
for (const mutate of [
  (p) => (p.items[0].entryId = p.items[1].entryId),
  (p) => (p.items[1].position = p.items[2].position),
  (p) => (p.items[0].position = -1),
  (p) => p.targets.shift(),
  (p) => p.targets.push(p.targets[0]),
  (p) => (p.items[0].ref.fileId = "different"),
  (p) => (p.targets[0].audioSha = "invalid hash"),
  (p) => (p.items[0].available = 1),
]) {
  const bad = structuredClone(source);
  mutate(bad);
  assert.throws(() => readPlaylist(bad, source.id), SelectaError);
}
assert.deepEqual(
  readPlaylist({ ...source, items: [...source.items].reverse() }, source.id),
  playlist,
);
assert.deepEqual(
  readPlaylist(fixture("playlist-readonly"), source.id),
  playlist,
);

const calls = [];
const preview = await matchLocal(
  playlist,
  local,
  async (fileId) => {
    calls.push(fileId);
    const detail = await file(fileId);
    detail.entry.localPath = "untrusted-path";
    if (fileId === "file-1") await new Promise((r) => setTimeout(r, 3));
    return detail;
  },
  fresh(),
);
assert.deepEqual(calls, ["file-1", "file-2"]);
assert.deepEqual(preview.ids, [local[0].id, local[1].id, local[0].id]);
assert.deepEqual(
  preview.rows.map((e) => e.reason ?? "ready"),
  ["ready", "platform", "ready", "ready", "unavailable"],
);
assert(!JSON.stringify(preview).includes("untrusted-path"));
const newList = localWrite(preview, source, "  My order ");
assert.deepEqual(newList, {
  name: "My order",
  ids: preview.ids,
  source: source.id,
  revision: source.revision,
  rows: [
    ["occasion-1", local[0].id],
    ["occasion-3", local[1].id],
    ["occasion-4", local[0].id],
  ],
  files: { [local[0].id]: "file-1", [local[1].id]: "file-2" },
});

// Sending back. The website playlist also has a streaming row and a file this
// computer doesn't hold. Neither may disappear because it isn't here.
const [one, two] = local.map((t) => t.id);
const three = "3".repeat(64);
const link = newList;
const entries = (plan) => plan.items.map((i) => i.entryId ?? "new");
const plan = (ids, files = link.files, remote = playlist, from = link) =>
  planSend(ids, files, remote, from);
assert.equal(plan([one, two, one]).same, true);
assert.equal(plan([one, two, one]).kept, 2);
const trimmed = plan([two, one]);
assert.deepEqual(entries(trimmed), [
  "occasion-2",
  "occasion-3",
  "occasion-4",
  "occasion-5",
]);
assert.deepEqual(
  trimmed.removed.map((r) => r.entryId),
  ["occasion-1"],
);
assert.deepEqual(trimmed.items[0], {
  entryId: "occasion-2",
  ref: { kind: "platform", platformTrackId: "platform-a" },
});
const grown = plan([one, two, one, three, two], {
  ...link.files,
  [three]: "file-3",
});
assert.deepEqual(entries(grown), [
  "occasion-1",
  "occasion-2",
  "occasion-3",
  "occasion-4",
  "occasion-5",
  "new",
  "new",
]);
assert.deepEqual(grown.added, [three, two]);
// A track the website doesn't know is left out and named.
assert.deepEqual(plan([one, two, one, three]).unknown, [three]);
assert.equal(plan([one, two, one, three]).same, true);
// Its answer was lost: the row is already there, so nothing is added twice.
const landed = structuredClone(playlist);
landed.revision++;
landed.items.push({
  entryId: "landed",
  position: 5,
  fileId: "file-3",
  title: "",
  artist: "",
});
assert.equal(
  plan([one, two, one, three], { ...link.files, [three]: "file-3" }, landed)
    .same,
  true,
);
// Someone removed the last row there. Ours isn't silently dropped: the plan
// says it would be put back, for a person to decide.
const shorter = { ...playlist, items: playlist.items.slice(0, 3) };
assert.deepEqual(plan([one, two, one], link.files, shorter).added, [one]);
// An emptied copy still leaves the rows it never held.
assert.deepEqual(entries(plan([])), ["occasion-2", "occasion-5"]);
const created = planSend([one, three, one], { [one]: "file-1" });
assert.deepEqual(
  [created.items.length, created.unknown, created.same],
  [2, [three], false],
);
// A Group row needs the Group's own copy of the file.
const team = {
  ...playlist,
  groupId: "g",
  items: [
    { ...playlist.items[0], available: true, groupEntryId: "shared-copy" },
  ],
};
const grouped = plan([one, one, two], link.files, team);
assert.equal(grouped.items[1].groupEntryId, "shared-copy");
assert.deepEqual(grouped.unknown, [two]);
// A copy in the vault stands for a row the library can't identify. It names
// the row, and once it's here it fills every place that row has.
const kept = {
  entry: "entry-1",
  name: "Ana - Rain.wav",
  size: 5,
  id: three,
  file: "file-1",
  here: false,
};
const shelf = (...entries) =>
  readVault({
    complete: true,
    folders: [
      { name: "Edits", owner: "Ana", entries: [{ ...kept, entry: "theirs" }] },
      { name: "Selecta", owner: null, entries },
    ],
  }).folders;
const unknownFile = await matchLocal(
  { ...playlist, items: playlist.items.map((i) => ({ ...i, title: "" })) },
  [local[1]],
  async (id) => (id === "file-1" ? null : file(id)),
  fresh(),
);
const waiting = withVault(unknownFile, shelf(kept), [local[1]]);
assert.deepEqual(
  waiting.rows.filter((r) => r.stored).map((r) => [r.title, r.stored.entry]),
  [
    ["Ana - Rain", "entry-1"],
    ["Ana - Rain", "entry-1"],
  ],
);
assert.deepEqual(waiting.ids, unknownFile.ids);
const arrived = withVault(unknownFile, shelf(kept), [
  local[1],
  { ...local[0], id: three },
]);
assert.deepEqual(
  arrived.ids.filter((id) => id === three),
  [three, three],
);
assert(!arrived.rows.some((r) => r.stored));
assert.throws(() => shelf({ ...kept, id: "not an identity" }), SelectaError);
const existing = {
  name: "My order",
  ids: [local[1].id, local[0].id, local[1].id],
};
assert.deepEqual(localWrite(preview, source, "my ORDER", existing), {
  ...newList,
  expected: existing.ids,
});
assert.deepEqual(changes(existing, preview.ids), {
  added: 1,
  removed: 1,
  same: false,
});
assert.deepEqual(
  changes(existing, [existing.ids[0], existing.ids[2], existing.ids[1]]),
  { added: 0, removed: 0, same: false },
);
assert.equal(changes(existing, existing.ids).same, true);
assert.equal(findLocal([existing], " my order "), existing);
assert.equal(newName([existing], "My order"), "My order (Selecta)");
const long = "x".repeat(120);
assert(isName(newName([{ name: long, ids: [] }], long)));
assert(!isName("   ") && !isName("a\u0007b") && !isName(long + "x"));
assert.throws(
  () => localWrite(preview, source, "Wrong name", existing),
  SelectaError,
);
for (const change of [
  null,
  { ...source, revision: 8 },
  { ...source, name: "Other" },
])
  assert.throws(() => localWrite(preview, change, "My order"), SelectaError);
const reordered = structuredClone(source);
[reordered.items[0].position, reordered.items[1].position] = [1, 0];
assert.throws(() => localWrite(preview, reordered, "My order"), SelectaError);
const different = structuredClone(source);
different.items[0].available = false;
assert.throws(() => localWrite(preview, different, "My order"), SelectaError);
const group = await matchLocal(
  readPlaylist(different, source.id),
  local,
  file,
  fresh(),
);
assert.equal(group.rows[0].reason, "unavailable");
assert.deepEqual(group.ids, [local[1].id, local[0].id]);

// Group availability is viewer-specific and may change independently of
// the revision. Old previews cannot authorize replacement after that.
const shared = structuredClone(source);
shared.groupId = "group-synthetic";
shared.items = shared.items
  .filter((i) => i.ref.kind === "file")
  .map((i, position) => ({
    ...i,
    position,
    groupEntryId: "access-" + position,
    available: true,
  }));
shared.itemCount = shared.items.length;
shared.targets = shared.targets.filter((t) => t.ref.kind === "file");
const groupView = await matchLocal(
  readPlaylist(shared, shared.id),
  local,
  file,
  fresh(),
);
assert.deepEqual(groupView.ids, preview.ids);
for (const mutate of [
  (p) => (p.groupId = "another-group"),
  (p) => (p.items[0].groupEntryId = "different"),
  (p) => delete p.items[0].groupEntryId,
  (p) => (p.items[0].available = false),
  (p) => delete p.items[0].available,
  (p) => (p.items[0].entryId = "fresh-occurrence"),
  (p) => (p.items[0].ref.fileId = "file-2"),
  (p) => (p.targets[0].audioSha = "c".repeat(64)),
  (p) => ([p.items[0].position, p.items[2].position] = [2, 0]),
]) {
  const next = structuredClone(shared);
  mutate(next);
  assert.equal(next.revision, shared.revision);
  assert.throws(
    () => localWrite(groupView, next, "My order", existing),
    /The playlist changed/,
  );
}
const revoked = structuredClone(shared);
for (const item of revoked.items)
  if (item.ref.fileId === "file-1") delete item.available;
const after = await matchLocal(
  readPlaylist(revoked, revoked.id),
  local,
  async (id) => {
    assert.equal(id, "file-2");
    return file(id);
  },
  fresh(),
);
assert.deepEqual(after.ids, [local[1].id]);
assert.equal(after.rows[0].reason, "unavailable");

// Live service response shapes from two synthetic members. A group can
// authorize an exact file even if the viewer has no personal entry.
const samples = fixture("group-synthetic");
assert.deepEqual(readGroups(samples.groups).rows, [
  { id: samples.view.groupId, name: "Pair", closed: false },
]);
assert.equal(readPage(samples.sets).rows[0].id, samples.view.id);
const exactId = samples.view.items[0].fileSha;
const exactLocal = { ...local[0], id: exactId };
const never = async () => {
  throw Error("Unnecessary personal file lookup");
};
const inspect = (p, local = []) =>
  matchLocal(readPlaylist(p, p.id), local, never, fresh());
const pinned = await inspect(samples.view, [exactLocal]);
assert.deepEqual(pinned.ids, [exactId]);
assert.equal(downloads(pinned).length, 0);
const missing = await inspect(samples.view);
assert.equal(
  downloads(missing)[0].groupEntryId,
  samples.view.items[0].groupEntryId,
);
assert.equal(downloads(missing)[0].fileSha, exactId);
assert.deepEqual(downloads(await inspect(samples.removed)), []);
assert.deepEqual((await inspect(samples.removed, [exactLocal])).ids, []);
assert.throws(
  () => localWrite(pinned, samples.removed, "Pair set"),
  /The playlist changed/,
);
const joined = structuredClone(samples.view);
joined.itemCount = 3;
const alternateId = "1".repeat(64);
joined.items.push(
  { ...joined.items[0], position: 1, entryId: "repeat" },
  {
    ...joined.items[0],
    position: 2,
    entryId: "other",
    groupEntryId: "new-entry",
    fileSha: alternateId,
  },
);
assert.deepEqual(
  downloads(await inspect(joined)).map((r) => r.fileSha),
  [exactId, alternateId],
);
assert.deepEqual((await inspect(joined, [exactLocal])).ids, [exactId, exactId]);
const swapped = structuredClone(samples.view);
swapped.items[0].fileSha = alternateId;
assert.throws(
  () => localWrite(pinned, swapped, "Pair set"),
  /The playlist changed/,
);
const refs = await matchLocal(
  readPlaylist(samples.borrowed, samples.borrowed.id),
  [exactLocal],
  async () => null,
  fresh(),
);
assert.deepEqual(
  refs.rows.map((r) => r.reason),
  ["unverified", "platform", "unverified"],
);
assert.deepEqual(downloads(refs), []);
for (const bad of [0, -1, 1.1, null]) {
  const p = structuredClone(samples.view);
  p.items[0].sizeBytes = bad;
  assert.throws(() => readPlaylist(p, p.id), SelectaError);
}
// A container edit keeps the same audioSha. A muted passage keeps the same
// duration. Neither is permission to replace the chosen file in a room.
const variants = fixture("identity");
assert.equal(variants.exact.audioSha, variants.otherContainerBytes.audioSha);
assert.notEqual(variants.exact.fileSha, variants.otherContainerBytes.fileSha);
assert.equal(variants.exact.durationMs, variants.silent64Bars.durationMs);
assert.notEqual(variants.exact.audioSha, variants.silent64Bars.audioSha);
assert(variants.exact.durationMs > variants.removed64Bars.durationMs);
const alternate = await matchLocal(
  playlist,
  local,
  async (fileId) =>
    fileId === "file-1" ? fixture("track-alternate") : file(fileId),
  fresh(),
);
assert.deepEqual(alternate.ids, [local[1].id]);
for (const musical of [
  variants.otherContainerBytes,
  variants.silent64Bars,
  variants.removed64Bars,
]) {
  const lookalike = await matchLocal(
    playlist,
    [
      { ...local[0], id: musical.fileSha },
      { ...local[1], remote: true },
    ],
    file,
    fresh(),
  );
  assert.equal(lookalike.ids.length, 0);
  assert.throws(
    () => localWrite(lookalike, source, "No replacements"),
    SelectaError,
  );
}
const blocked = await matchLocal(
  playlist,
  [{ ...local[0], unavailable: "Offline" }, local[1]],
  async (id) => (id === "file-2" ? null : file(id)),
  fresh(),
);
assert.equal(blocked.rows[0].reason, "missing");
assert.equal(blocked.rows[2].reason, "unverified");
assert.deepEqual(blocked.ids, []);
for (const mutate of [
  (d) => (d.file._id = "different"),
  (d) => (d.entry.fileId = "different"),
  (d) => (d.file.audioSha = "a".repeat(64)),
  (d) => (d.entry.fileSha = "not an identity"),
]) {
  await assert.rejects(
    matchLocal(
      playlist,
      local,
      async (id) => {
        const raw = await file(id);
        mutate(raw);
        return raw;
      },
      fresh(),
    ),
    SelectaError,
  );
}
await assert.rejects(
  matchLocal(
    playlist,
    local,
    async () => {
      throw Error("network interrupted");
    },
    fresh(),
  ),
  /network interrupted/,
);
const stop = new AbortController();
await assert.rejects(
  matchLocal(
    playlist,
    local,
    async (id) => {
      stop.abort();
      return file(id);
    },
    stop.signal,
  ),
  { name: "AbortError" },
);
// A repeated track's surviving occurrence (and its local notes) is exact.
{
  const one = playlist.items[0];
  const id = local[0].id;
  const two = { ...one, position: 1, entryId: "second" };
  const repeated = { ...playlist, items: [one, two] };
  const copy = {
    source: playlist.id,
    revision: playlist.revision,
    rows: [
      [one.entryId, id],
      [two.entryId, id],
    ],
    keys: { [one.entryId]: "first-key", [two.entryId]: "second-key" },
  };
  const change = planSend([id], {}, repeated, copy, ["second-key"]);
  assert.deepEqual(
    change.items.map((row) => row.entryId),
    ["second"],
  );
  assert.equal(change.items[0].localRow, "second-key");
  const kept = survivors([id, id], { ...playlist, items: [two] }, copy, [
    "second-key",
    "first-key",
  ]);
  assert.deepEqual(kept, { ids: [id], rows: ["second-key"] });
}
const ana = { memberId: "ana", displayName: " Ana " };
const circle = readFriends({
  me: { memberId: "me", displayName: "Me" },
  link: null,
  friends: [{ ...ana, about: null, friendsSince: 1 }],
  incoming: [{ ...ana, requestId: "ask-1", about: "Drum and bass" }],
  outgoing: [],
});
assert.deepEqual(circle.friends, [{ id: "ana", name: "Ana", about: "" }]);
assert.equal(circle.incoming[0].request, "ask-1");
assert.throws(() => readFriends({ me: ana }), SelectaError);
// Discontinued accounts still have a grant the owner can revoke.
const viewers = readViewers({
  page: [{ memberId: "gone", displayName: null, role: "viewer" }],
  isDone: false,
  continueCursor: "next",
});
assert.equal(viewers.rows[0].name, "Account unavailable");
assert.throws(
  () =>
    readViewers({ page: [], isDone: false, continueCursor: "next" }, viewers),
  SelectaError,
);
assert.throws(
  () =>
    readViewers({ page: [{ memberId: "bad", role: "owner" }], isDone: true }),
  SelectaError,
);
// A friend's shared playlists are picked out by who owns them.
const mixed = readPage({
  page: [
    { id: "a", name: "Hers", itemCount: 1, revision: 1, ownerId: "ana" },
    { id: "b", name: "Older service", itemCount: 1, revision: 1 },
  ],
  isDone: true,
});
assert.deepEqual(
  mixed.rows.map((r) => r.owner),
  ["ana", undefined],
);
console.log(
  "Selecta · checked ordered repeats, exact matches, missing files, read-only sources, stale revisions and cancellation.",
);
