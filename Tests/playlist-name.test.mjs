import test from "node:test";
import assert from "node:assert/strict";
import { playlistName } from "../src/music.ts";

test("a new playlist uses the local calendar and clock", () => {
  assert.equal(
    playlistName([], new Date(2026, 0, 4, 0, 7, 9)),
    "2026-01-04T00:07:09",
  );
});

test("Enter still works when two playlist names already use that second", () => {
  const names = ["2026-11-01t01:30:00", "2026-11-01T01:30:00 (2)"];
  const lists = names.map((name) => ({ name }));
  assert.equal(
    playlistName(lists, new Date(2026, 10, 1, 1, 30, 0)),
    "2026-11-01T01:30:00 (3)",
  );
});
