import assert from "node:assert/strict";
import test from "node:test";
import { busyDesk, restartHold, transferHold } from "../src/update-approval.ts";

const desk = (patch = {}, playing = false) => ({
  view: {
    board: { decks: [{ id: "clip", rev: 2, starts: 3, playing }] },
  },
  ...patch,
});
const take = (automatic) => ({
  record: [48000, true, true, false, 0],
  recordings: { active: "take-1", automatic },
});
const crowd = {
  room: {
    role: "dj-1",
    group: { people: [{ role: "dj-1" }, { role: "dj-2" }] },
  },
};
const alone = {
  room: { role: "dj-1", group: { people: [{ role: "dj-1" }] } },
};

test("leaving a room for a restart never cuts off music or a recording", () => {
  assert.equal(busyDesk(desk()), false);
  assert.equal(busyDesk(desk({}, true)), true);
  assert.equal(busyDesk(desk(take(true))), true);
});

test("a restart waits for the music, the set and the audience", () => {
  for (const [s, streaming, performing, hold] of [
    [desk(), false, false, ""],
    [desk(alone), false, false, ""],
    [desk({}, true), false, false, "Restarts when the music stops"],
    [desk(take(true)), false, false, "Restarts when the recording ends"],
    [desk(take(true)), false, true, "Restarts when the set ends"],
    [desk(take(false)), false, false, "Restarts when the recording ends"],
    [desk(), true, false, "Restarts when the stream ends"],
    [desk(), undefined, false, "Checking the stream"],
    [desk(crowd), false, false, "Restarts when you leave the room"],
    [desk({ obs: {} }), false, false, "Restarts when sound to OBS stops"],
    [
      desk({ review: {} }),
      false,
      false,
      "Restarts when you close the recording",
    ],
    [
      desk({ importing: { active: true } }),
      false,
      false,
      "Restarts when the import ends",
    ],
  ])
    assert.equal(restartHold(s, streaming, performing), hold);
});

test("a download goes on during a set but never beside a stream", () => {
  assert.equal(transferHold(desk(take(false), true), false), "");
  assert.equal(transferHold(desk(), true), "Downloads when the stream ends");
  assert.equal(
    transferHold(desk(crowd), false),
    "Downloads when you leave the room",
  );
});
