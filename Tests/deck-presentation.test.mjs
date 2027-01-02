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
test("a mapped tempo fader stays on screen while the layout shows it", () => {
  assert.equal(showsTempo("auto", true), true);
  assert.equal(showsTempo("auto", false), false);
  assert.equal(showsTempo("compact", true), false);
  assert.equal(showsTempo("full", false), true);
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
