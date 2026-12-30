import test from "node:test";
import assert from "node:assert/strict";
import {
  bindings,
  conflict,
  combo,
  display,
  heldKey,
  validShortcut,
  hit,
  defaults,
} from "../src/keyboard-bindings.ts";

test("the factory assignments are unique, including all four deck pairs", () => {
  for (const action of defaults.list) {
    assert.equal(validShortcut(action.setting, action.key), true, action.id);
    assert.equal(
      conflict(defaults, action.id, action.key),
      undefined,
      action.id,
    );
  }
  assert.equal(hit(defaults, "Ctrl+Comma").id, "settings");
  assert.equal(hit(defaults, "Shift+Slash").id, "help");
  assert.equal(hit(defaults, "Ctrl+Alt+Shift+KeyK").id, "deckCueRight");
  assert.equal(
    conflict(defaults, "audience", "Ctrl+Alt+Shift+KeyK").id,
    "deckCueRight",
  );
  assert.equal(defaults.byId.audience.key, "");
  assert.equal(defaults.byId.talk.key, "F8");
});

test("printed keys follow the user's keyboard layout", () => {
  assert.equal(combo({ key: ",", code: "KeyM", ctrlKey: true }), "Ctrl+Comma");
  assert.equal(combo({ key: "a", code: "KeyQ" }), "KeyA");
  assert.equal(
    combo({ key: "?", code: "Comma", shiftKey: true }),
    "Shift+Slash",
  );
});
test("reassignment frees the old chord, reads existing talk choices and leaves the on-air mic independent", () => {
  const values = {
    "shortcut.settings": "Ctrl+KeyP",
    "voice.key": "Mouse4",
    "voice.style": "toggle",
    "shortcut.audience": "Ctrl+Comma",
    "mic.activation": "hold",
  };
  const map = bindings((k) => values[k]);
  assert.equal(hit(map, "Ctrl+Comma").id, "audience");
  assert.equal(hit(map, "Ctrl+KeyP").id, "settings");
  assert.equal(hit(map, "Mouse4").style, "toggle");
  assert.equal(hit(map, "Ctrl+Comma").style, "hold");
  assert.equal(hit(map, "F8"), undefined);
  assert.equal(display("Ctrl+Comma"), "Ctrl+,");
  assert.equal(display("Ctrl+Shift+KeyP", true), "Cmd+Shift+P");
  assert.equal(display("Shift+Slash"), "?");
  assert.equal(display("Mouse4"), "Mouse button 5");
  assert.equal(display(""), "");
});
test("one changed deck key also moves the other layers", () => {
  const map = bindings((k) =>
    k === "shortcut.deckPlayLeft" ? "KeyP" : undefined,
  );
  for (const mods of ["", "Shift+", "Ctrl+Alt+", "Ctrl+Alt+Shift+"]) {
    assert.equal(hit(map, mods + "KeyA"), undefined);
    assert.equal(hit(map, mods + "KeyP").id, "deckPlayLeft");
  }
  assert.equal(conflict(map, "deckCueRight", "KeyC").id, "deckNudgeBackLeft");
  assert.equal(conflict(map, "deckPlayLeft", "KeyF").id, "findTrack");
});
test("reject duplicate imports and system combinations without arming either mic", () => {
  for (const key of [
    "Mouse0",
    "Mouse2",
    "ControlLeft",
    "Ctrl+Ctrl+KeyT",
    "Ctrl+Equal",
    "Ctrl+Shift+Minus",
    "Alt+F4",
    "KeyÑ",
    "Tab",
    "Enter",
    "Shift+",
    "Ctrl+F8+KeyR",
  ])
    assert.equal(validShortcut("voice.key", key), false, key);
  assert.equal(validShortcut("shortcut.deckPlayLeft", "Shift+KeyP"), false);
  assert.ok(validShortcut("voice.key", "Ctrl+Shift+KeyT"));
  const map = bindings((k) => (k === "shortcut.audience" ? "F8" : undefined));
  assert.equal(hit(map, "F8"), undefined);
});
test("shortcut capture honors AltGr and releases when a modifier or the main key is released", () => {
  const e = {
    code: "KeyP",
    ctrlKey: true,
    altKey: true,
    getModifierState: () => true,
  };
  assert.equal(combo(e), "");
  assert.equal(combo({ ...e, getModifierState: () => false }), "Ctrl+Alt+KeyP");
  assert.equal(combo({ button: 3, shiftKey: true }), "Shift+Mouse3");
  for (const [button, buttons, code, label] of [
    [1, 4, "Mouse1", "Middle mouse button"],
    [3, 8, "Mouse3", "Mouse button 4"],
    [4, 16, "Mouse4", "Mouse button 5"],
  ]) {
    assert.equal(combo({ button, buttons }), code);
    assert.equal(combo({ button: 1, buttons }), code);
    assert.equal(display(code), label);
    assert.ok(heldKey(code, { button: 1, buttons: 0 }));
  }
  assert.equal(heldKey("Mouse4", { button: 1, buttons: 16 }), false);
  assert.equal(combo({ key: "?", shiftKey: true }), "Shift+Slash");
  assert.equal(
    combo({ key: "K", code: "KeyK", ctrlKey: true, shiftKey: true }),
    "Ctrl+Shift+KeyK",
  );
  assert.equal(heldKey("Ctrl+KeyP", { code: "ControlLeft" }), true);
  assert.equal(heldKey("Ctrl+KeyP", { code: "KeyP" }), true);
  assert.equal(heldKey("Ctrl+KeyP", { code: "ShiftLeft" }), false);
  assert.equal(heldKey("Ctrl+Mouse3", { button: 3 }), true);
});
