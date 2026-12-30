import assert from "node:assert/strict";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, unlinkSync, rmdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { exchange } from "../src/assistant/turn.ts";
import { evaluation, grade } from "../src/assistant/eval.ts";
import { scoreSet } from "./assistant-score.mjs";

test("order scoring caps repeat credit and separates transitions from overlap", () => {
  const result = scoreSet(["a", "a", "b", "c"], ["c", "b", "c", "a"]);
  assert.equal(result.hits, 3);
  assert.equal(result.inOrder, 2);
  assert.equal(result.directedPairs, 1);
  assert.equal(result.possiblePairs, 3);
  assert.equal(scoreSet(["a", "a", "a"], ["a"]).hits, 1);
});

test("offline eval scores saved outcomes, rejects a missing edit and grades ordered track IDs", () => {
  const script = fileURLToPath(
    new globalThis.URL("./assistant-eval.mjs", import.meta.url),
  );
  const directory = mkdtempSync(join(tmpdir(), "selecta-eval-"));
  const reference = join(directory, "reference.json");
  const sample = join(directory, "sample.json");
  const run = (a, b, set = false) => {
    writeFileSync(reference, JSON.stringify(a));
    writeFileSync(sample, JSON.stringify(b));
    return spawnSync(
      process.execPath,
      [script, ...(set ? ["--set"] : []), reference, sample],
      { encoding: "utf8" },
    );
  };
  try {
    const result = evaluation({
      ...exchange("Correct the first drop"),
      answer: "Moved",
      feedback: { helpful: true },
      actions: ["Move drop to 60s"],
      reviews: [{}],
      tools: ["inspect", "listen", "marker"],
    });
    const expected = {
      ...result,
      expected: { ...result.expected, actionIncludes: ["drop to 60s"] },
    };
    const good = run(expected, result);
    assert.equal(good.status, 0, good.stderr);
    const failed = run(expected, {
      ...result,
      observed: { ...result.observed, actions: [], reviewCount: 0 },
    });
    assert.equal(failed.status, 1);
    assert.match(failed.stderr, /Too few reviewed markers/);
    assert.match(failed.stderr, /Too few completed actions/);
    assert.match(failed.stderr, /Missing action drop to 60s/);
    assert.equal(
      run(expected, { ...result, question: "Something else" }).status,
      1,
    );
    assert.equal(run({ ...result, expected: {} }, result).status, 1);
    const score = run(["a", "b", "c"], ["b", "c", "a", "d"], true);
    assert.equal(score.status, 0, score.stderr);
    assert.equal(JSON.parse(score.stdout).directedPairs, 1);
    const cards = evaluation({ ...exchange("Set"), cards: ["a", "b", "c"] });
    const saved = run(cards, ["a", "c"], true);
    assert.equal(saved.status, 0, saved.stderr);
    assert.equal(JSON.parse(saved.stdout).hits, 2);
    assert.deepEqual(grade(cards.observed, { requiredTracks: ["a", "d"] }), [
      "Missing track d",
    ]);
    assert.equal(run(["a"], [null], true).status, 1);
  } finally {
    unlinkSync(reference);
    unlinkSync(sample);
    rmdirSync(directory);
  }
});
