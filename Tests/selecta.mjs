// node Tests/selecta.mjs · Node 24, offline and independent of Tauri.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  changes,
  connectionOrigin,
  downloads,
  readGroups,
  findLocal,
  isName,
  localWrite,
  matchLocal,
  newName,
  readPage,
  readPlaylist,
  SelectaError,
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
assert.equal(
  connectionOrigin(" https://sample.convex.site/ "),
  "https://sample.convex.site",
);
for (const bad of [
  "http://sample.convex.site",
  "https://sample.convex.site/file",
  "https://sample.convex.site?key=anything",
  "https://sample.convex.site#part",
  "https://example.invalid@sample.convex.site",
  "https://sample.convex.site.not-this.invalid",
  "https://localhost/",
  "https://example.com",
  "file:///sample.convex.site",
])
  assert.throws(() => connectionOrigin(bad), SelectaError);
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
});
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
    /Refresh to review/,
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
  /Refresh to review/,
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
  /Refresh to review/,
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
console.log(
  "Selecta · checked ordered repeats, exact matches, missing files, read-only sources, stale revisions and cancellation.",
);
