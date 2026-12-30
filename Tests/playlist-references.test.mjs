import test from "node:test";
import assert from "node:assert/strict";
import { decorate } from "../src/music.ts";

test("linking includes every playlist, private or kept on Selecta", async () => {
  const { referenceRows } = await import("../src/reference-matches.ts");
  const id = "ref:beatport:456";
  const catalog = {
    playlists: ["open", "private", "kept"].map((key) => ({
      key,
      name: key,
      ids: ["other", id, id],
    })),
    private_lists: ["private"],
    selecta_links: { kept: {} },
  };
  assert.deepEqual(
    referenceRows(catalog, id).map((r) => [r.key, r.index]),
    [
      ["open", 1],
      ["open", 2],
      ["private", 1],
      ["private", 2],
      ["kept", 1],
      ["kept", 2],
    ],
  );
});

test("private provider rows survive a reload without becoming audio or duplicating library rows", () => {
  const ids = ["ref:soundcloud:123", "ref:beatport:456"];
  const catalog = {
    local: {},
    private_lists: ["mine"],
    playlist_references: { [ids[0]]: { title: "Fixture", artist: "DJ" } },
    playlists: [
      { key: "mine", ids },
      { key: "second", ids },
    ],
  };
  const { songs } = decorate({ catalog, songs: [] });
  assert.deepEqual(
    songs.map((s) => s.id),
    ids,
  );
  assert.equal(songs[0].title, "Fixture");
  assert.equal(songs[1].meta.BeatportID, "456");
  assert.ok(songs.every((s) => s.privateList && s.unavailable && !s.path));
});
import vm from "node:vm";
import { readFileSync } from "node:fs";
test("Explorer requests playlist review only for a playlist drop, preserving native file tickets", () => {
  const posts = [];
  const window = {
    chrome: {
      webview: {
        postMessageWithAdditionalObjects: (msg, files) =>
          posts.push([JSON.parse(msg).payload.req, files]),
      },
    },
    __TAURI_INTERNALS__: { transformCallback: () => 1 },
  };
  window.top = window;
  const source = readFileSync("src-tauri/src/explorer.js", "utf8");
  vm.runInNewContext(source, {
    window,
    location: { origin: "local" },
    __LOCAL_ORIGINS__: ["local"],
    __INVOKE_KEY__: "test",
  });
  const files = [{ name: "Colour.m3u8" }];
  window.selectaImportFiles(files, "a", true);
  window.selectaImportFiles(files, "b");
  assert.equal(posts[0][0].playlist, true);
  assert.equal(posts[0][0].ticket, "a");
  assert.equal(posts[0][1], files);
  assert.ok(!posts[1][0].playlist);
});

test("an offline package row reconnects only to its exact local recording", () => {
  const id = "c".repeat(64);
  const catalog = {
    local: {},
    playlists: [{ key: "mine", ids: [id, id] }],
    private_lists: ["mine"],
    playlist_references: {
      [id]: { title: "Away", artist: "DJ", key: "4A", bpm: "174" },
    },
  };
  const offline = decorate({ catalog, songs: [] }).songs;
  assert.equal(offline.length, 1);
  assert.equal(offline[0].title, "Away");
  assert.equal(offline[0].marks.bpm, 174);
  assert.ok(offline[0].unavailable);
  const local = {
    ...offline[0],
    path: "Music/Away.wav",
    unavailable: undefined,
  };
  const found = decorate({ catalog, songs: [local] }).songs;
  assert.equal(found.length, 1);
  assert.equal(found[0].path, local.path);
  assert.equal(found[0].privateList, true);
});

test("a later version of a private file shows its lock", () => {
  const song = (id) => ({ id, title: id, artist: "", path: "", meta: {} });
  const { songs } = decorate({
    catalog: {
      local: {},
      playlists: [],
      private_tracks: ["old"],
      private_from: { new: "old", "rb:1": "old" },
    },
    songs: ["old", "new", "other"].map(song),
  });
  assert.deepEqual(
    songs.map((s) => s.privateTrack),
    [true, true, false],
  );
  assert.deepEqual(
    songs.map((s) => s.inheritedLock),
    [false, true, false],
  );
});

test("a track that only its private playlist covers has no lock to remove", () => {
  const list = { key: "dubs", name: "Dubs", folder: [], ids: ["a"] };
  const { songs } = decorate({
    catalog: {
      local: {},
      playlists: [list],
      private_lists: ["dubs"],
      private_from: { a: "rb:1", copy: "a" },
    },
    songs: ["a", "copy"].map((id) => ({
      id,
      title: "a",
      artist: "",
      path: "",
      meta: {},
    })),
  });
  assert.equal(songs[0].privateList, true);
  assert.equal(songs[0].privateTrack, false);
  assert.equal(songs[1].privateList, true);
  assert.equal(songs[1].privateTrack, false);
  assert.equal(songs[0].inheritedLock, false);
  // The other file can be unlocked explicitly without removing the list lock.
  assert.equal(songs[1].inheritedLock, true);
  assert.equal(songs[0].lockReason, songs[1].lockReason);
  assert.match(songs[1].lockReason, /private playlist/i);
});

test("a missing lock reason is not evidence of a manual lock", () => {
  const { songs } = decorate({
    catalog: {
      local: {},
      playlists: [],
      private_tracks: ["old", "copy", "folder"],
      lock_sources: { copy: "copy", folder: "music_folder", open: "track" },
    },
    songs: ["old", "copy", "folder", "open"].map((id) => ({
      id,
      title: id,
      artist: "",
      path: "",
      meta: {},
    })),
  });
  assert.match(songs[0].lockReason, /reason not recorded/i);
  assert.match(songs[1].lockReason, /same audio/i);
  assert.match(songs[2].lockReason, /folder/i);
  assert.equal(songs[3].lockReason, undefined);
});

test("a track of another DJ or computer keeps its details until its file is here", async () => {
  const { canDragSong } = await import("../src/deck-drop.ts");
  const ids = ["d".repeat(64), "pc:c1:rb:7"];
  const label = { title: "Lent", artist: "DJ", bpm: "128", seconds: "301" };
  const catalog = {
    local: {},
    playlists: [{ key: "mine", ids: [...ids, "pc:c1:unknown"] }],
    playlist_references: {
      [ids[0]]: { ...label, from: "device" },
      [ids[1]]: { ...label, from: "pc:c1" },
    },
  };
  const { songs } = decorate({ catalog, songs: [] });
  assert.deepEqual(
    songs.map((s) => [s.id, s.title, s.marks.bpm, s.meta.TotalTime]),
    ids.map((id) => [id, "Lent", 128, "301"]),
  );
  // One kind of row, whoever has the file.
  assert.deepEqual(
    songs.map((s) => [s.unavailable, s.remote, s.away, s.from?.key]),
    [
      ["No local audio", undefined, "device", undefined],
      ["No local audio", undefined, "pc:c1", "computers"],
    ],
  );
  assert.ok(songs.every(canDragSong));
  const own = { id: ids[0], title: "Mine", artist: "", path: "a.wav" };
  const [found] = decorate({ catalog, songs: [own] }).songs;
  assert.deepEqual(
    [found.title, found.away, found.unavailable],
    ["Mine", undefined, undefined],
  );
  // Its drive isn't connected, so its DJ can still supply it.
  const { attachBeatport } = await import("../src/beatport-data.ts");
  catalog.beatport = { pinned: {}, files: {}, sets: {}, unavailable: [ids[0]] };
  const [offline] = attachBeatport(decorate({ catalog, songs: [own] })).songs;
  assert.ok(offline.unavailable);
  assert.equal(offline.away, "device");
});
