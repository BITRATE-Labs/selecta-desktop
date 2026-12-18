import assert from "node:assert/strict";
import {
  updateButton,
  restartWarning,
  djName,
  nameLimit,
  askNext,
  claimSlot,
  bubbleCap,
} from "../src/shell-rules.ts";

const update = { build: { app: "0.7.0" } };
const state = (policy, pending, u = update) => ({ policy, pending, update: u });
assert.equal(updateButton(undefined, false), null);
assert.equal(updateButton(state("auto", false, null), false), null);
assert.equal(updateButton(state("off", false), false), null);
const known = updateButton(state("notify", false), false);
assert.equal(known.label, "Update available");
assert.equal(known.version, "0.7.0");
assert.equal(known.restart, false);
const staged = updateButton(state("auto", true), false);
assert.equal(staged.label, "Restart to update");
assert.equal(staged.restart, true);
assert.equal(updateButton(state("auto", true), true).label, "Restarting…");

assert.equal(restartWarning(false, false, "solo"), "");
assert.equal(restartWarning(true, true, "keeper"), "");
assert.equal(
  restartWarning(true, false, "solo"),
  "Restarting now stops playback.",
);
assert.equal(
  restartWarning(false, true, "member"),
  "Restarting now ends the recording and leaves the room.",
);
assert.equal(
  restartWarning(true, true, "member"),
  "Restarting now stops playback, ends the recording and leaves the room.",
);

assert.equal(djName("  DJ   Shadow \n"), "DJ Shadow");
assert.equal(djName("\u0007Bell\u202eevil"), "Bellevil");
assert.equal(djName(" \t "), "");
assert.equal(djName("x".repeat(40)).length, nameLimit);
assert.equal(Array.from(djName("🎧".repeat(40))).length, nameLimit);
assert.equal(
  djName("a".repeat(nameLimit - 1) + " b"),
  "a".repeat(nameLimit - 1),
);

assert.equal(askNext("idle", "ask"), "pending");
assert.equal(askNext("pending", "ask"), "pending");
assert.equal(askNext("pending", "accepted"), "accepted");
assert.equal(askNext("pending", "declined"), "declined");
assert.equal(askNext("pending", "failed"), "idle");
assert.equal(askNext("declined", "ask"), "pending");
assert.equal(askNext("idle", "accepted"), "idle", "unsolicited answer");
assert.equal(askNext("declined", "accepted"), "declined", "late answer");
assert.equal(askNext("accepted", "ask"), "accepted");
assert.equal(askNext("accepted", "left"), "idle");

const ends = new Array(bubbleCap).fill(0);
for (let i = 0; i < bubbleCap; i++) {
  const slot = claimSlot(ends, 100);
  assert.equal(slot, i);
  ends[slot] = 100 + 2600;
}
assert.equal(claimSlot(ends, 200), -1, "full pool drops");
ends[5] = 150;
assert.equal(claimSlot(ends, 200), 5, "expired node is reused");
