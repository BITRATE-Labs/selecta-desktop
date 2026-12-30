import assert from "node:assert/strict";
import test from "node:test";
import { editableLabel, padLabel } from "../src/sample-name.ts";

test("pad suggestions fit the clock and preserve complete mix names", () => {
  const title = "Northbound Lights (Extended Version)";
  assert.equal(padLabel(title, 120), title);
  assert.equal(padLabel(title, 32), "Northbound Lights…");
  assert.equal(padLabel("A".repeat(32), 32), "A".repeat(32));
  assert.equal(padLabel("🎛".repeat(121), 120), "🎛".repeat(119) + "…");
  assert.equal(padLabel("  / \\ ", 120), "Sample");
});
test("sample names use the room's scalar limit without trimming during typing", () => {
  assert.equal(editableLabel("A/B\\C\nD ", 120), "ABCD ");
  assert.equal(editableLabel("🎛".repeat(121), 120), "🎛".repeat(120));
});
