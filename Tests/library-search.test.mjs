import test from "node:test";
import assert from "node:assert/strict";
import { runnerImport } from "vite";

globalThis.window = new EventTarget();
const { module: api } = await runnerImport("./src/api.ts");
const { module: music } = await runnerImport("./src/music.ts");

const song = (id, title, Comments) => ({
  id,
  title,
  artist: "Artist",
  key: "",
  tagged: true,
  marks: { bpm: 174, grid: 0, cue: 0, drop: 0 },
  ...(Comments === undefined ? {} : { meta: { Comments } }),
});
const find = (rows, words) =>
  api.filterTracks(rows, words, "", "", "").map((s) => s.id);

test("search matches a comment alone or together with the title", () => {
  const rows = [
    song("a", "First", "Rolling opener"),
    song("b", "Second", ""),
    song("c", "Third"),
  ];
  assert.deepEqual(find(rows, "OPENER"), ["a"]);
  assert.deepEqual(find(rows, "first rolling"), ["a"]);
  assert.deepEqual(find(rows, "second rolling"), []);
  assert.deepEqual(find(rows, "undefined"), []);
});

test("a linked local file is found by its Rekordbox comment", () => {
  const { songs } = music.decorate({
    songs: [song("a", "First")],
    catalog: {
      local: {},
      playlists: [],
      jumps: [],
      linked: {
        lists: [],
        items: {
          a: {
            fields: { Comments: "Rolling opener" },
            cues: [],
            tempos: [],
            markers: [],
            issue: "",
          },
        },
      },
    },
  });
  assert.deepEqual(find(songs, "opener"), ["a"]);
});
