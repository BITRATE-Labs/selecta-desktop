import test from "node:test";
import assert from "node:assert/strict";
import { hintAddsInfo } from "../src/hint-rules.ts";
test("skip redundant captions, labels and descriptions", () => {
  for (const [title, label, extra] of [
    ["BASICBIT", "BASICBIT", ""],
    ["Master", " MASTER ", "Master."],
    ["Open decks…", "Open\n decks", ""],
    ["Play", "▶ Play", ""],
  ])
    assert.equal(hintAddsInfo(title, label, extra, false), false);
});
test("retain clipped names, icon labels, different actions and help", () => {
  for (const args of [
    ["BASICBIT", "BASICBIT", "", true],
    ["Visuals", "", "", false],
    ["Play", "▶", "", false],
    ["Load track", "Load", "", false],
    ["Sync", "Sync", "Follow the master", false],
    ["C++", "C", "", false],
  ])
    assert.equal(hintAddsInfo(...args), true);
});
