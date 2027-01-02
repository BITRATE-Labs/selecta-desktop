import test from "node:test";
import assert from "node:assert/strict";
import {
  performedOrder,
  suggestedCredit,
  publicCredit,
  descriptionText,
} from "../src/tracklist-draft.ts";

test("performed order uses allowed, intersecting master passages and preserves replays", () => {
  const passages = [
    ["a", 10, 30],
    ["b", 8, 20],
    ["b", 9, 19],
    ["b", 21, 40],
    ["private", 15, 19],
    ["before", 0, 12],
    ["after", 30, 40],
  ].map(([id, start, end]) => ({ id, start, end }));
  const result = performedOrder(passages, [6, 3, 2, 0, 5, 1], 12, 30);
  assert.deepEqual(result, [1, 0, 3]);
  assert.deepEqual(
    performedOrder(passages, [6, 3, 2, 0, 5, 1], 12, 30, (id) => id),
    [1, 0],
  );
});

test("draft keeps version credits and defaults unsafe or incomplete metadata to ID", () => {
  assert.equal(
    suggestedCredit({
      artist: "BASIC",
      title: "Pulse (Nova Extended Club Mix)",
    }),
    "BASIC - Pulse (Nova Club Mix)",
  );
  assert.equal(
    suggestedCredit({ artist: "BASIC", title: "Pulse VIP (Original Mix)" }),
    "BASIC - Pulse VIP",
  );
  for (const title of [
    "",
    "C:/Music/song.wav",
    "song.flac",
    "file\\x",
    "a".repeat(64),
    "bad\nline",
  ]) {
    assert.equal(suggestedCredit({ artist: "Artist", title }), "ID");
  }
  assert.equal(suggestedCredit(undefined), "ID");
});

test("description contains just numbered reviewed labels, including distinct IDs", () => {
  assert.equal(
    descriptionText([{ label: "A - Track" }, { label: "ID" }, { label: "ID" }]),
    "Track List:\n1. A - Track\n2. ID\n3. ID",
  );
});

test("publication options hide ambiguous versions until the DJ chooses a credit", () => {
  for (const title of [
    "Pulse VIP",
    "Pulse (Unreleased)",
    "Pulse (Dubplate)",
    "Pulse v2",
    "Pulse [private edit]",
  ]) {
    const option = publicCredit({ artist: "BASIC", title });
    assert.equal(option.initial, "ID");
    assert.equal(option.full, "BASIC - " + title);
    assert.equal(option.artist, "BASIC - ID");
  }
  assert.equal(
    publicCredit({ artist: "BASIC", title: "Pulse (Nova Remix)" }).edit,
    "BASIC - Pulse (ID Edit)",
  );
  assert.equal(
    publicCredit({ artist: "BASIC", title: "Pulse (Original Mix)" }).initial,
    "BASIC - Pulse",
  );
  assert.deepEqual(
    publicCredit({ artist: "BASIC", title: "C:/work/song.wav" }),
    { initial: "ID", full: "ID" },
  );
});
