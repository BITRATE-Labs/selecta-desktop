import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { crossGain, silence } from "../src/silence-rule.ts";

const deck = (part = {}) => ({
  playing: true,
  holding: false,
  fader: 1,
  trim: 1,
  assign: -1,
  ...part,
});
const board = (cross, decks, master = 0.8) => ({ cross, master, decks });

// engine/tests/mix.rs reads the same cases, so the two curves cannot drift.
test("the crossfader curve matches the engine", () => {
  const cases = JSON.parse(
    readFileSync(new URL("crossfader-cases.json", import.meta.url), "utf8"),
  );
  for (const c of cases) assert.equal(crossGain(c.cross, c.assign), c.gain);
});

test("faders up on the wrong side of the crossfader are muted and nothing plays", () => {
  const b = board(1, [deck(), deck({ assign: 1, playing: false })]);
  assert.deepEqual(silence(b, 0, false), { by: "cross", alone: true });
  assert.equal(silence(b, 1, false), undefined);
  assert.equal(silence({ ...b, cross: 0 }, 0, false), undefined);
});

test("a controller resting just short of the end still counts, a quiet blend does not", () => {
  const b = (cross) => board(cross, [deck()]);
  assert.equal(silence(b(0.995), 0, false)?.by, "cross");
  assert.equal(silence(b(0.95), 0, false), undefined);
});

test("closed fader, paused, held cue and bypassed decks say nothing", () => {
  for (const part of [
    { fader: 0 },
    { fader: 0.03 },
    { playing: false },
    { holding: true },
    { assign: 0 },
    { assign: 1 },
  ])
    assert.equal(silence(board(1, [deck(part)]), 0, false), undefined);
});

test("a headphone cue explains the silence only while another deck is heard", () => {
  const heard = deck({ assign: 1 });
  assert.equal(silence(board(1, [deck(), heard]), 0, true), undefined);
  assert.deepEqual(silence(board(1, [deck(), heard]), 0, false), {
    by: "cross",
    alone: false,
  });
  // Every playing deck is on the closed side, as on 2026-12-24.
  const both = board(1, [deck(), deck()]);
  assert.deepEqual(silence(both, 0, true), { by: "cross", alone: true });
  for (const part of [{ fader: 0 }, { trim: 0 }, { holding: true }])
    assert.equal(
      silence(board(1, [deck(), { ...heard, ...part }]), 0, true)?.alone,
      true,
    );
});

test("vinyl on a line input counts as heard while its channel is open", () => {
  const vinyl = deck({ assign: 1, playing: false });
  const line = (i) => i === 1;
  const b = (part) => board(1, [deck(), { ...vinyl, ...part }]);
  assert.equal(silence(b(), 0, true, line), undefined);
  assert.equal(silence(b(), 0, false, line)?.alone, false);
  for (const part of [{ fader: 0 }, { trim: 0 }, { assign: -1 }])
    assert.equal(silence(b(part), 0, true, line)?.alone, true);
  // The song under a line input is not in the mix, so nothing mutes it.
  assert.equal(
    silence(board(1, [deck()]), 0, false, () => true),
    undefined,
  );
});

test("trim and master at zero use the same notice", () => {
  assert.equal(silence(board(0, [deck({ trim: 0 })]), 0, false)?.by, "trim");
  // Trim comes before the headphone cue, so a cue cannot explain it.
  assert.equal(
    silence(board(0, [deck({ trim: 0 }), deck()]), 0, true)?.by,
    "trim",
  );
  assert.deepEqual(silence(board(0, [deck(), deck()], 0), 0, true), {
    by: "master",
    alone: true,
  });
  // Fix the deck first. The master shows once the crossfader is open.
  assert.equal(silence(board(1, [deck()], 0), 0, false)?.by, "cross");
});
