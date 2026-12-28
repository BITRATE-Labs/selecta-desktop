import { setImmediate } from "node:timers";
import test from "node:test";
import assert from "node:assert/strict";
import { ShortcutPress, AudienceSwitch } from "../src/shortcut-hold.ts";

const hold = { key: "Ctrl+Shift+KeyP", style: "hold" };
const toggle = { ...hold, style: "toggle" };
test("one activation per press, release on any part, blur or replacement", () => {
  const tap = new ShortcutPress();
  const changes = [];
  const activate = (style) => {
    changes.push(style);
    return () => changes.push("stop");
  };
  tap.down(hold, activate);
  tap.down(hold, activate);
  assert.equal(tap.up({ code: "KeyQ" }), false);
  assert.equal(tap.up({ code: "ControlRight" }), true);
  tap.up({ code: "KeyP" });
  tap.down(toggle, activate);
  tap.up({ code: "KeyP" });
  tap.down(hold, activate);
  tap.cancel();
  tap.cancel();
  assert.deepEqual(changes, ["hold", "stop", "toggle", "hold", "stop"]);
});
test("a hold only closes the audience mic it opened and does not revive a cancelled press", async () => {
  const changes = [];
  let ready;
  const mic = new AudienceSwitch((value) => {
    changes.push(value);
    return value
      ? new Promise((done) => {
          ready = done;
        })
      : Promise.resolve();
  }, assert.fail);
  const tap = new ShortcutPress();
  tap.down(hold, (style) => mic.press(style, true, 1));
  tap.cancel();
  assert.deepEqual(changes, []);
  tap.down(hold, (style) => mic.press(style, false, 2));
  tap.cancel();
  assert.deepEqual(changes, [2, 0]);
  ready();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(changes.at(-1), 0);
});
test("two fast toggles against the same snapshot end off even while the input opens", async () => {
  const changes = [];
  const mic = new AudienceSwitch(async (value) => {
    changes.push(value);
  }, assert.fail);
  mic.press("toggle", false, 1);
  mic.press("toggle", false, 1);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(changes.slice(0, 2), [1, 0]);
  assert.equal(changes.at(-1), 0);
  mic.sync(false);
  mic.press("toggle", true, 2);
  assert.equal(changes.at(-1), 0);
});
test("a rejected input never retries without a fresh gesture", async () => {
  const changes = [],
    errors = [];
  const mic = new AudienceSwitch(
    async (value) => {
      changes.push(value);
      throw Error("select an input");
    },
    (e) => errors.push(e.message),
  );
  mic.press("toggle", false, 2);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(errors, ["select an input"]);
  assert.deepEqual(changes, [2]);
  mic.press("toggle", false, 2);
  assert.deepEqual(changes, [2, 2]);
});
