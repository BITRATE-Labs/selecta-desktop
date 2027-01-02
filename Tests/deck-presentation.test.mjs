import test from "node:test";
import assert from "node:assert/strict";
import {
  deckPresentation,
  readPresentation,
  showsTempo,
} from "../src/deck-presentation-rule.ts";

test("faders alone keep full controls, while mapped mixer and pitch use compact controls", () => {
  const keys = new Set([
    "h.fader",
    ...["trim", "low", "mid", "high", "pitch", "fader"].map((k) => "a." + k),
  ]);
  assert.equal(deckPresentation(7, "auto", keys), "full");
  assert.equal(deckPresentation(0, "auto", keys), "compact");
  assert.equal(deckPresentation(0, "full", keys), "full");
  assert.equal(deckPresentation(7, "compact", keys), "compact");
  keys.delete("a.pitch");
  assert.equal(deckPresentation(0, "auto", keys), "full");
});
test("Auto keeps the layout's tempo fader, and adds one to a deck no controller covers", () => {
  assert.equal(showsTempo("auto", "compact", true), true);
  assert.equal(showsTempo("auto", "compact", false), false);
  assert.equal(showsTempo("auto", "full", false), true);
  assert.equal(showsTempo("compact", "compact", true), false);
  assert.equal(showsTempo("full", "full", false), true);
  // Per-deck controls are off.
  assert.equal(showsTempo("compact", undefined, true), true);
  assert.equal(showsTempo("full", undefined, false), false);
});
test("saved control choices are validated per deck", () => {
  assert.deepEqual(readPresentation('["full","compact",true]'), [
    "full",
    "compact",
    "auto",
    "auto",
    "auto",
    "auto",
    "auto",
    "auto",
  ]);
  assert.deepEqual(readPresentation("{"), Array(8).fill("auto"));
});
