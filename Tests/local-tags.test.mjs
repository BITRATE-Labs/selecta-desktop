import test from "node:test";
import assert from "node:assert/strict";
import {
  applyTags,
  readTags,
  saveTags,
  saveTagEdits,
  tagKey,
} from "../src/local-tags.ts";
const song = {
  id: "one",
  title: "Old",
  key: "F",
  artist: "DJ",
  meta: { Genre: "DnB", ISRC: "keep" },
  mine: { cues: [{ at: 12 }] },
};
const patch = { title: "New", key: "4A", genre: "DnB; Liquid", energy: 4 };
test("local edits survive reload, preserve source and cues, and can be removed", () => {
  let stored;
  const store = {
    getItem: () => stored,
    setItem: (_, s) => {
      stored = s;
    },
  };
  saveTags(store, song, patch);
  const tags = readTags(store);
  const edited = applyTags(song, tags);
  assert.equal(edited.key, "4A");
  assert.equal(song.key, "F");
  assert.equal(edited.title, "New");
  assert.equal(edited.artist, "DJ");
  assert.equal(edited.meta.Genre, "DnB; Liquid");
  assert.equal(edited.meta.ISRC, "keep");
  assert.equal(edited.energy, 4);
  assert.equal(edited.mine, song.mine);
  assert.equal(song.title, "Old");
  assert.equal(song.meta.Genre, "DnB");
  saveTags(store, song, undefined);
  assert.equal(applyTags(song, readTags(store)), song);
});
test("only the intended local track gets edited", () => {
  const tags = new Map([[tagKey(song), patch]]);
  for (const other of [
    { ...song, remote: true },
    { ...song, id: "two" },
  ])
    assert.equal(applyTags(other, tags), other);
  const native = {
    ...song,
    id: "rb:5",
    nativeRow: "rb:5",
    path: "file:///A.wav",
  };
  assert.notEqual(tagKey(native), tagKey({ ...native, path: "file:///B.wav" }));
});
test("invalid values and corrupt storage cannot silently replace saved work", () => {
  const store = { getItem: () => "{broken", setItem: () => assert.fail() };
  assert.throws(() => saveTags(store, song, patch));
  for (const bad of [
    { title: " " },
    { energy: 6 },
    { key: "13B" },
    { energy: 1.5 },
    { artist: 123 },
    { id: "hijacked" },
  ])
    assert.throws(
      () => saveTags({ ...store, getItem: () => null }, song, bad),
      /invalid/i,
    );
});
test("an imported row keeps its edits when linked to a file and restores cleanly", async () => {
  const { linkedTags } = await import("../src/local-tags.ts");
  const imported = {
    ...song,
    id: "rb:4",
    nativeRow: "rb:4",
    path: "C:/music/tune.wav",
  };
  const bound = { ...song, path: imported.path };
  const links = { "rb:4": { id: bound.id } };
  let stored;
  const store = {
    getItem: () => stored,
    setItem: (_, v) => {
      stored = v;
    },
  };
  saveTags(store, imported, patch);
  const projected = (file) =>
    applyTags(
      file,
      linkedTags(readTags(store), links, new Map([[file.id, file]])),
    );
  assert.equal(projected(bound).title, "New");
  assert.equal(projected({ ...bound, path: "C:/music/new.wav" }).title, "Old");
  saveTags(store, bound, undefined, links);
  assert.equal(projected(bound).title, "Old");
  assert.equal(readTags(store).size, 0);
});
test("a batch visits bindings once and respects later overrides of a specific copy", () => {
  let stored;
  const store = {
    getItem: () => stored,
    setItem: (_, v) => {
      stored = v;
    },
  };
  const songs = Array.from({ length: 100 }, (_, i) => ({
    ...song,
    id: "f" + i,
    path: "track" + i,
  }));
  const imports = songs.map((s, i) => ({ ...s, nativeRow: "source:" + i }));
  const links = Object.fromEntries(
    imports.map((s) => [s.nativeRow, { id: s.id }]),
  );
  let reads = 0;
  const bindings = new Proxy(links, {
    ownKeys(obj) {
      reads++;
      return Reflect.ownKeys(obj);
    },
  });
  saveTagEdits(
    store,
    imports.map((song) => ({ song, patch })),
    bindings,
  );
  assert.equal(reads, 0);
  const current = saveTagEdits(
    store,
    [...songs.map((song) => ({ song })), { song: imports[0], patch }],
    bindings,
  );
  assert.equal(reads, 1);
  assert.deepEqual([...current], [[tagKey(imports[0]), patch]]);
});
test("rejects quota errors and never writes remote overrides", () => {
  let calls = 0;
  const storage = {
    getItem: () => null,
    setItem: () => {
      calls++;
      throw Error("quota");
    },
  };
  assert.throws(
    () => saveTags(storage, { ...song, remote: true }, patch),
    /Invalid/,
  );
  assert.equal(calls, 0);
  assert.throws(() => saveTags(storage, song, patch), /quota/);
  assert.equal(calls, 1);
});
