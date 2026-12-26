import test from "node:test";
import assert from "node:assert/strict";
import { advanceMix, startMix } from "../src/auto-mix.ts";
const deck = (id, playing = false) => ({
  id,
  rev: 1,
  playing,
  length: id ? 48000 * 120 : 0,
  pos: 0,
  fader: playing ? 1 : 0,
  trim: 1,
  pitch: 0,
  marks: { bpm: 120 },
  assign: 0,
});
function setup() {
  const decks = [deck("a", true), deck(""), deck("c"), deck("")];
  const mix = startMix(decks, 1, "b");
  const go = (id = "b") => advanceMix(mix, decks, id, 1);
  return { mix, decks, go };
}
test("preload, start muted, crossfade from playback time, consume only after handoff", () => {
  const { decks, go } = setup();
  assert.equal(go().op, "wait");
  decks[1] = { ...deck("b"), rev: 2 };
  assert.equal(go().op, "wait");
  decks[0].pos = 112 * 48000;
  assert.equal(go().op, "play");
  assert.equal(go().op, "wait");
  decks[1].playing = true;
  decks[0].pos += 4 * 48000;
  decks[1].pos = 4 * 48000;
  const step = go();
  assert.equal(step.op, "fade");
  assert.equal(step.level, 0.5);
  decks[1].fader = decks[0].fader = 0.5;
  decks[0].pos = decks[0].length;
  decks[0].playing = false;
  decks[1].pos = 8 * 48000;
  assert.equal(go().level, 1);
  decks[1].fader = 1;
  decks[0].fader = 0;
  assert.equal(go().op, "done");
});
test("manual changes, replaced tracks and queue edits stop automation", () => {
  for (const change of [
    { rev: 3 },
    { playing: false },
    { fader: 0.4 },
    { loop_out: 20 },
    { jog: { touch: true } },
  ]) {
    const { decks, go } = setup();
    Object.assign(decks[0], change);
    assert.throws(() => go());
  }
  assert.throws(() => setup().go("other"));
  const { decks, go } = setup();
  decks[2].playing = true;
  assert.throws(() => go());
  assert.throws(() => startMix(decks, 1, "b"));
});
test("a full queue alternates decks at different playback rates without touching the other decks", () => {
  const decks = [deck("a", true), deck(""), deck("c"), deck("")];
  decks[0].fader = 0.76;
  const untouched = structuredClone(decks.slice(2));
  for (const [n, id] of ["next", "last", "encore"].entries()) {
    const source = n % 2,
      target = 1 - source;
    const a = decks[source],
      b = decks[target],
      speed = [1.06, 0.94, 1][n];
    const mix = startMix(decks, target, id);
    Object.assign(b, { id, rev: b.rev + 1, length: 48000 * 120, pos: 0 });
    let starts = 0,
      done = false;
    for (let i = 0; i < 6000; i++) {
      const step = advanceMix(mix, decks, id, speed);
      if (step.op === "play") {
        assert.equal(b.fader, 0);
        b.playing = true;
        starts++;
      }
      if (step.op === "fade") {
        assert.ok(b.playing);
        assert.ok(Math.abs(step.from + step.level - 0.76) < 1e-6);
        a.fader = step.from;
        b.fader = step.level;
      }
      if (step.op === "done") {
        done = true;
        break;
      }
      if (b.playing) b.pos += 1200;
      a.pos = Math.min(a.pos + 1200 * speed, a.length);
      if (a.pos === a.length) a.playing = false;
    }
    assert.equal(starts, 1);
    assert.ok(done);
    assert.equal(a.fader, 0);
    assert.equal(b.fader, 0.76);
    assert.deepEqual(decks.slice(2), untouched);
  }
});
test("an open incoming channel must be muted before starting", () => {
  const decks = [deck("a", true), { ...deck(""), fader: 1 }];
  const mix = startMix(decks, 1, "b");
  decks[1] = { ...deck("b"), rev: 2, fader: 1 };
  assert.equal(advanceMix(mix, decks, "b", 1).op, "mute");
  assert.throws(() => advanceMix(mix, decks, "b", 1));
});
