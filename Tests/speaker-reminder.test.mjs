import assert from "node:assert/strict";
import test from "node:test";
import { SpeakerReminder, mixPlaying } from "../src/speaker-reminder.ts";

test("muting while music is playing waits for the next empty to playing transition", () => {
  const r = new SpeakerReminder();
  assert.equal(r.update(false, true, 1), false);
  assert.equal(r.update(true, false, 2), false);
  assert.equal(r.update(true, true, 3), false);
  assert.equal(r.update(true, true, 400000), false);
  assert.equal(r.update(false, true, 400001), false);
  assert.equal(r.update(true, true, 400002), true);
  assert.equal(r.update(false, true, 400003), false);
  assert.equal(r.update(true, true, 400004), true);
});

test("dismissal lasts five minutes without popping back into a running set", () => {
  const r = new SpeakerReminder();
  assert.equal(r.update(true, true, 1), true);
  r.dismiss(1000);
  assert.equal(r.update(true, true, 1001), false);
  r.update(false, true, 1002);
  assert.equal(r.update(true, true, 300999), false);
  assert.equal(r.update(true, true, 301000), false);
  r.update(false, true, 301001);
  assert.equal(r.update(true, true, 301002), true);
  r.dismiss(301003);
  r.update(false, true, 301004);
  r.update(false, false, 301005);
  r.update(false, true, 301006);
  assert.equal(r.update(true, true, 301007), true);
});

test("the hint uses the master path, including a fader opening, and ignores a cue", () => {
  const deck = {
    playing: true,
    trim: 1,
    fader: 1,
    assign: -1,
    length: 100,
    parts: 7,
  };
  const active = (d = {}, b = {}, line = false) =>
    mixPlaying(
      { master: 1, cross: 0, decks: [{ ...deck, ...d }], ...b },
      () => line,
    );
  assert.equal(active(), true);
  for (const patch of [
    { playing: false },
    { holding: true },
    { key_preview: true },
    { fader: 0 },
    { trim: 0 },
    { parts: 0 },
    { length: 0 },
  ])
    assert.equal(active(patch), false, JSON.stringify(patch));
  assert.equal(active({}, { cross: 1 }), false);
  assert.equal(active({}, { master: 0 }), false);
  assert.equal(active({}, {}, true), false);
  assert.equal(
    active({ playing: false }, { sampler: { mask: 1, level: 0.5 } }),
    true,
  );
  assert.equal(
    active({ playing: false }, { sampler: { mask: 1, level: 0 } }),
    false,
  );
});
