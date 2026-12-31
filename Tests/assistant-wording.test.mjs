import assert from "node:assert/strict";
import { test } from "node:test";
import { style, withoutDashes } from "../src/assistant/wording.ts";

test("em dashes become ordinary punctuation", () => {
  for (const [reply, shown] of [
    ["Done — deck 3 is on phrase.", "Done, deck 3 is on phrase."],
    ["Sorry—I meant the primary drop.", "Sorry, I meant the primary drop."],
    ["Deck 2 – the loud one – is off.", "Deck 2, the loud one, is off."],
    ["Moved it. — Deck 3 stays.", "Moved it. Deck 3 stays."],
    ["The break runs 1:02—1:30.", "The break runs 1:02 to 1:30."],
    ["— Both are together.", "Both are together."],
    ["Both are together —", "Both are together"],
    ["Two drops:\n— 0:44\n— 1:06", "Two drops:\n0:44\n1:06"],
    ["Set it -- then checked.", "Set it, then checked."],
    [
      "A drum-and-bass set at 172-174 BPM.",
      "A drum-and-bass set at 172-174 BPM.",
    ],
    ["Bars 5–8 loop.", "Bars 5–8 loop."],
  ])
    assert.equal(withoutDashes(reply), shown);
});

test("titles, artists and quotations keep their own", () => {
  const seen = {
    results: [
      { result: { rows: [{ title: "Night — Day", artist: "A — B" }] } },
      { result: { error: "Broken — thing" } },
    ],
    history: [{ answer: "Old — words", question: "x" }],
  };
  assert.equal(
    withoutDashes("Night — Day by A — B — it fits.", seen),
    "Night — Day by A — B, it fits.",
  );
  assert.equal(
    withoutDashes('You asked for "one — two" — here it is.', seen),
    'You asked for "one — two", here it is.',
  );
  assert.equal(
    withoutDashes("Broken — thing. Old — words.", seen),
    "Broken, thing. Old, words.",
  );
  // A name is matched as text, never as a pattern.
  assert.equal(
    withoutDashes("(.*) — a — b", [{ name: "(.*) — a" }]),
    "(.*) — a, b",
  );
});

test("the style rules follow themselves and stay short", () => {
  assert.doesNotMatch(style, /[—–]/);
  assert.ok(style.length < 480, String(style.length));
});
