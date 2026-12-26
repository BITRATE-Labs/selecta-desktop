import test from "node:test";
import assert from "node:assert/strict";
import { decorate } from "../src/music.ts";

test("linking includes editable playlists regardless of privacy and excludes synced rows", async () => {
  const { referenceRows } = await import("../src/reference-matches.ts");
  const id = "ref:beatport:456";
  const catalog = {
    playlists: ["open", "private", "synced"].map((key) => ({
      key,
      name: key,
      ids: ["other", id, id],
    })),
    private_lists: ["private"],
    selecta_links: { synced: {} },
  };
  assert.deepEqual(
    referenceRows(catalog, id).map((r) => [r.key, r.index]),
    [
      ["open", 1],
      ["open", 2],
      ["private", 1],
      ["private", 2],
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
});

test("a track that only its private playlist covers has no lock to remove", () => {
  const list = { key: "dubs", name: "Dubs", folder: [], ids: ["a"] };
  const { songs } = decorate({
    catalog: {
      local: {},
      playlists: [list],
      private_lists: ["dubs"],
      private_from: { a: "rb:1" },
    },
    songs: [{ id: "a", title: "a", artist: "", path: "", meta: {} }],
  });
  assert.equal(songs[0].privateList, true);
  assert.equal(songs[0].privateTrack, false);
});
