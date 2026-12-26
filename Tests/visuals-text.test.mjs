import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  canDismiss,
  pagesOpen,
  visualsName,
  visualsNews,
  withoutDismissed,
} from "../src/visuals-text.ts";
// The desk's own tests hold it to the same file.
const cases = JSON.parse(
  readFileSync(new URL("./visuals-status.json", import.meta.url), "utf8"),
);
test("the button says the word, the reason and the one thing to do", () => {
  assert.equal(visualsName(undefined), "Visuals");
  assert.equal(visualsName(cases.off), "Visuals");
  assert.equal(
    visualsName(cases["on-air"]),
    "Visuals, on air. OBS is streaming your visuals.",
  );
  assert.equal(
    visualsName(cases["in-obs"]),
    "Visuals, in OBS. Your visuals are in OBS’s live picture.",
  );
  assert.equal(
    visualsName(cases.hidden),
    "Visuals, not showing. Hidden in OBS. Show the source in OBS.",
  );
  assert.equal(
    visualsName(cases.unknown),
    "Visuals, ready. Open in OBS. Connect OBS to see if it is on screen.",
  );
});
test("only what may be on purpose can be dismissed, until it changes", () => {
  const some = Object.keys(cases).filter((k) => canDismiss(cases[k]));
  assert.deepEqual(some, ["hidden", "lost"]);
  assert.equal(withoutDismissed(cases.hidden, "hidden").state, "ready");
  assert.equal(withoutDismissed(cases.hidden, "lost").state, "not-showing");
  assert.equal(withoutDismissed(cases.frozen, "frozen").state, "not-showing");
  assert.equal(withoutDismissed(undefined, "hidden"), undefined);
});
test("only leaving and returning to the screen is read out", () => {
  assert.equal(visualsNews(undefined, cases["on-air"]), undefined);
  assert.equal(visualsNews("ready", cases["on-air"]), undefined);
  assert.equal(visualsNews("on-air", cases.frozen), visualsName(cases.frozen));
  assert.equal(visualsNews("not-showing", cases.test), undefined);
  assert.equal(visualsNews("not-showing", cases["on-air"]), "Visuals, on air.");
  assert.equal(visualsNews("not-showing", cases.off), "Visuals, off.");
});
test("an open page is only called open", () => {
  assert.deepEqual([undefined, 0, 1, 2].map(pagesOpen), [
    "0 pages open",
    "0 pages open",
    "1 page open",
    "2 pages open",
  ]);
});
