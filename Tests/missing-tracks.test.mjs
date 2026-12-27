import test from "node:test";
import assert from "node:assert/strict";
import { runnerImport } from "vite";
import {
  changeAdditions,
  playlistPositions,
} from "../src/playlist-additions.ts";

globalThis.window = new EventTarget();
const { module } = await runnerImport("./src/missing-tracks.tsx");
const { withoutMissing } = module;
const gone = (id, rest) => ({ id, unavailable: "No file", ...rest });
const ids = (rows) => rows.map((t) => t.id);

test("only rows with no file and no way to get one are left out", () => {
  const rows = [
    { id: "a" },
    gone("rb:1"),
    gone("bp:7", { beatport: { id: "7", state: "missing" } }),
    gone("ref:soundcloud:12"),
    gone("ref:beatport:12"),
    gone("pc:1:9", { remote: true }),
    gone("d".repeat(64), { away: "device" }),
    gone("rb:2"),
  ];
  const { rows: left, missing } = withoutMissing(rows, false);
  assert.deepEqual(ids(missing), ["rb:1", "rb:2"]);
  assert.deepEqual(
    ids(left),
    ids(rows).filter((id) => !id.startsWith("rb:")),
  );
  assert.deepEqual(withoutMissing(rows, true), { rows, missing });
  // Nothing to hide keeps the same list, so nothing is drawn again.
  assert.equal(withoutMissing(left, false).rows, left);
});

test("a playlist keeps its numbers, and a drop its hidden rows", () => {
  const list = ["a", "rb:1", "b", "a", "rb:1", "c"];
  const songs = list.map((id) => (id === "rb:1" ? gone(id) : { id }));
  const { rows, missing } = withoutMissing(songs, false);
  assert.equal(missing.length, 2);
  const at = playlistPositions(list, rows);
  assert.deepEqual(at, [0, 2, 3, 5]);
  // Between the second "a" and "c", past the hidden row.
  const overlay = { source: null, originals: list, placed: new Map() };
  assert.deepEqual(
    changeAdditions({ ids: list, overlay }, "new", undefined, {
      index: at[2],
      id: rows[2].id,
      after: true,
    }),
    [{ id: "new", near: { row: "a", nth: 1, after: true } }],
  );
});
