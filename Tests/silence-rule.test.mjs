import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  crossGain,
  onlySound,
  silence,
  watchSilence,
} from "../src/silence-rule.ts";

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
  // Every playing deck is on the closed side.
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

// Plays `steps` of [time, board] and says when deck 1 names what mutes it.
function timeline(steps, end, watched = 0) {
  let watch = {},
    n = 0,
    on = false;
  const changes = [];
  for (let now = 0; now <= end; now += 10) {
    while (n + 1 < steps.length && steps[n + 1][0] <= now) n++;
    watch = watchSilence(watch, steps[n][1], watched, false, () => false, now);
    const shown = !!watch.muted && now >= watch.muted.from;
    if (shown !== on) changes.push(now);
    on = shown;
  }
  return changes;
}
const muted = board(1, [deck()]),
  paused = board(1, [deck({ playing: false })]),
  open = board(0, [deck()]);

test("with nothing heard, a deck that starts muted says so at once", () => {
  assert.deepEqual(
    timeline(
      [
        [0, paused],
        [5000, muted],
      ],
      9000,
    ),
    [5000],
  );
});
test("the notice stays through pause and play while nothing is heard", () => {
  const steps = [
    [0, open],
    [1000, muted],
    [3000, paused],
    [4000, muted],
    [5000, paused],
    [6500, muted],
  ];
  assert.deepEqual(timeline(steps, 9000), [1700]);
  // A longer pause ends it.
  assert.deepEqual(timeline(steps.slice(0, 3), 9000), [1700, 5000]);
  // So does the fix, at once and also during the pause.
  assert.deepEqual(
    timeline([...steps.slice(0, 3), [3500, board(0, paused.decks)]], 9000),
    [1700, 3500],
  );
});
test("cuts on the only deck that plays never show a notice", () => {
  const cuts = Array.from({ length: 40 }, (_, n) => [
    n * 690,
    n % 2 ? muted : open,
  ]);
  assert.deepEqual(timeline(cuts, 27000), []);
});
test("while other music is heard, the notice keeps its two seconds", () => {
  const other = deck({ assign: 1 });
  const on = board(1, [deck(), other]);
  assert.deepEqual(
    timeline(
      [
        [0, board(0, [deck(), other])],
        [1000, on],
      ],
      9000,
    ),
    [3000],
  );
  // One that is already on stays on when the other deck starts.
  assert.deepEqual(
    timeline(
      [
        [0, paused],
        [1000, muted],
        [1500, on],
      ],
      9000,
    ),
    [1000],
  );
  // Scratching pauses it. Each pause starts over.
  const cuts = Array.from({ length: 10 }, (_, n) => [
    n * 1500,
    n % 2 ? board(1, [deck({ playing: false }), other]) : on,
  ]);
  assert.deepEqual(timeline(cuts, 14000), []);
  // The other deck drops out for a moment.
  assert.deepEqual(
    timeline(
      [
        [0, on],
        [1000, board(1, [deck(), { ...other, fader: 0 }])],
        [1400, on],
      ],
      1900,
    ),
    [],
  );
});

test("a deck is the only sound when it is open and no other one is", () => {
  const none = () => false;
  const one = deck({ length: 1 }),
    two = deck({ length: 1, assign: 1 });
  const only = (cross, decks, line = none) =>
    onlySound(board(cross, decks), 0, line);
  assert.equal(only(0, [one, { ...two, fader: 0 }]), true);
  assert.equal(only(0, [one, { ...two, playing: false }]), true);
  // Its replacement is parked before it plays.
  assert.equal(only(0, [{ ...one, playing: false }]), true);
  assert.equal(only(0, [one, two]), false);
  assert.equal(only(-1, [one, two]), true);
  assert.equal(only(1, [one]), false);
  assert.equal(only(0, [{ ...one, fader: 0 }]), false);
  assert.equal(
    only(0, [one, { ...two, playing: false }], (i) => i === 1),
    false,
  );
});
