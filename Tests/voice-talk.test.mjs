import { test } from "node:test";
import assert from "node:assert/strict";
import { eventCode, keyName, Presses, Talk } from "../src/voice-talk.ts";
import { findDevice, readVoice, sameDevice } from "../src/voice-settings.ts";
const push = { mode: "push", style: "hold", tail: 200 };

test("hold talks while pressed and a little longer", () => {
  const t = new Talk(push);
  assert.equal(t.allow(0), "off");
  t.down("key");
  assert.equal(t.allow(5000), "talk");
  t.up("key", 5000);
  assert.equal(t.allow(5199), "talk");
  assert.equal(t.allow(5200), "off");
  // Letting go of something not held is nothing.
  t.up("button", 9000);
  assert.equal(t.allow(9001), "off");
});
test("the key and the button together end with the last one", () => {
  const t = new Talk({ ...push, tail: 0 });
  t.down("key");
  t.down("button");
  t.up("key", 1);
  assert.equal(t.allow(2), "talk");
  t.up("button", 3);
  assert.equal(t.allow(4), "off");
});
test("toggle needs a second press, and a release ends it", () => {
  const t = new Talk({ ...push, style: "toggle" });
  t.down("key");
  t.up("key", 1);
  assert.equal(t.allow(9999), "talk");
  t.down("button");
  assert.equal(t.allow(9999), "off");
  t.down("key");
  t.release();
  assert.equal(t.allow(9999), "off");
});
test("a blip keeps a real hold and ends press on, press off", () => {
  const t = new Talk(push);
  t.down("key");
  t.settle();
  assert.equal(t.allow(9), "talk");
  t.set({ ...push, style: "toggle" });
  t.down("key");
  t.settle();
  assert.equal(t.allow(9), "off");
});
test("a key nobody can see counts as let go until it is seen again", () => {
  for (const style of ["hold", "toggle"]) {
    const t = new Talk({ ...push, style });
    t.down("key");
    assert.equal(t.allow(9, true), "off");
    assert.equal(t.allow(9), "talk");
  }
  const t = new Talk(push);
  t.down("button");
  assert.equal(t.allow(9, true), "talk");
});
test("mute and deafen always win", () => {
  for (const mode of ["push", "voice"])
    for (const style of ["hold", "toggle"]) {
      const t = new Talk({ mode, style, tail: 200 });
      t.down("key");
      t.setMuted(true);
      assert.equal(t.allow(0), "off");
      if (mode === "push") assert.equal(t.down("key"), false);
      t.setMuted(false);
      assert.equal(t.allow(0), mode === "voice" ? "voice" : "off");
      t.down("key");
      t.setDeaf(true);
      assert.equal(t.allow(0), "off");
      // Unmuting is a wish to talk, so it also hears again.
      t.setMuted(false);
      assert.equal(t.deaf, false);
      t.setMuted(true);
      t.setDeaf(true);
      t.setDeaf(false);
      assert.equal(t.allow(0), "off");
    }
});
test("a change of mode lets go", () => {
  const t = new Talk(push);
  t.down("key");
  t.set({ ...push, style: "toggle" });
  assert.equal(t.allow(0), "off");
});
test("presses between two snapshots are all heard once", () => {
  const log = [];
  const p = new Presses();
  const read = (held, count) =>
    p.read(
      [held, count],
      () => log.push("down"),
      () => log.push("up"),
    );
  // Counted before this window looked.
  read(true, 7);
  assert.deepEqual(log, []);
  read(false, 7);
  read(true, 8);
  read(true, 8);
  read(false, 8);
  assert.deepEqual(log.splice(0), ["down", "up"]);
  read(false, 9);
  assert.deepEqual(log.splice(0), ["down", "up"]);
  read(true, 10);
  read(true, 11);
  assert.deepEqual(log.splice(0), ["down", "up", "down"]);
  read(false, 11);
  assert.deepEqual(log, ["up"]);
});
test("typing and deck keys have no name here", () => {
  for (const code of [
    "KeyA",
    "Digit1",
    "Numpad1",
    "Space",
    "Enter",
    "Escape",
    "Tab",
    "ArrowLeft",
    "Mouse0",
    "Mouse2",
    // Held, these change what the deck keys do.
    "ControlRight",
    "ControlLeft",
    "ShiftRight",
    "AltRight",
  ])
    assert.equal(keyName(code), undefined, code);
  assert.equal(keyName("F8"), "F8");
  assert.equal(keyName(eventCode({ button: 3 })), "Mouse button 4");
  assert.equal(eventCode({ code: "F9" }), "F9");
});
test("stored choices come back whole or not at all", () => {
  const base = readVoice(null);
  assert.equal(base.mode + base.style + base.key, "pushholdF8");
  assert.equal(readVoice('{"key":"ControlRight"}').key, "F8");
  assert.equal(readVoice('{"key":"F13"}').key, "F13");
  assert.equal(base.ready, false);
  assert.deepEqual(readVoice("nonsense"), base);
  assert.deepEqual(readVoice("null"), base);
  const odd = readVoice(
    JSON.stringify({
      volume: 900,
      hang: "long",
      mode: "shout",
      threshold: -30,
      output: { id: 4 },
      people: { a: { volume: 1.5, muted: true }, b: { volume: 9 } },
    }),
  );
  assert.equal(odd.volume, base.volume);
  assert.equal(odd.hang, base.hang);
  assert.equal(odd.mode, "push");
  assert.equal(odd.threshold, -30);
  assert.equal(odd.output, undefined);
  assert.deepEqual(odd.people, { a: { volume: 1.5, muted: true } });
  assert.equal(readVoice('{"speakers":true,"mode":"voice"}').mode, "push");
});
test("a pinned device is found again or missed, never swapped", () => {
  const list = [
    { id: "1", label: "Headphones (USB)" },
    { id: "2", label: "Speakers" },
  ];
  assert.equal(findDevice(list, { id: "1", label: "x" }), list[0]);
  assert.equal(
    findDevice(list, { id: "old", label: "Headphones (USB)" }),
    list[0],
  );
  assert.equal(findDevice(list, { id: "gone", label: "Gone" }), undefined);
  assert.equal(findDevice(list), undefined);
  assert.ok(sameDevice("Headphones (USB) (1234:abcd)", "Headphones (USB)"));
  assert.ok(!sameDevice("Headphones (USB)", ""));
});
