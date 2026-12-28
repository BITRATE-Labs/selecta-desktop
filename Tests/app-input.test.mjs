import assert from "node:assert/strict";
import test from "node:test";
import {
  deckAction,
  deskShortcut,
  globalShortcut,
} from "../src/app/shortcut.ts";

import { bindings } from "../src/keyboard-bindings.ts";
let dialogs = 0;
let menu = false;
globalThis.document = {
  querySelectorAll: () => ({ length: dialogs }),
  querySelector: (selector) =>
    dialogs || (menu && selector.includes(".menuList")),
};
globalThis.HTMLElement = class {
  matches(selector) {
    return selector.includes("input");
  }
  getAttribute() {
    return this.label;
  }
  blur() {
    this.blurred = true;
  }
};
globalThis.HTMLInputElement = class extends globalThis.HTMLElement {};

const key = (key, options = {}) => ({
  key,
  getModifierState: () => false,
  ...options,
});
const decks = [0, 1, 2, 3, 4, 5, 6, 7];

test("Settings tolerates only its own open dialog and no held cue", () => {
  const comma = key(",", { ctrlKey: true });
  assert.equal(globalShortcut(comma, {}, false, false, false), "settings");
  assert.equal(globalShortcut(comma, {}, true, false, false), undefined);
  dialogs = 1;
  assert.equal(globalShortcut(comma, {}, false, true, false), "settings");
  assert.equal(globalShortcut(comma, {}, false, false, false), undefined);
  dialogs = 2;
  assert.equal(globalShortcut(comma, {}, false, true, false), undefined);
  dialogs = 0;
});

test("Find and pane keys respect review mode, menus and modifiers", () => {
  const find = key("k", { metaKey: true, code: "KeyK" });
  const pane = key("4", { altKey: true, repeat: true });
  assert.equal(globalShortcut(find, {}, true, false, false), "quick-find");
  assert.equal(
    globalShortcut({ ...find, shiftKey: true }, {}, false, false, false),
    undefined,
  );
  assert.equal(
    globalShortcut(find, { review: {} }, false, false, false),
    undefined,
  );
  assert.equal(globalShortcut(pane, {}, false, false, false), 3);
  assert.equal(
    globalShortcut(pane, { review: {} }, false, false, false),
    undefined,
  );
  menu = true;
  assert.equal(globalShortcut(pane, {}, false, false, false), undefined);
  assert.equal(deskShortcut(key("a"), decks), undefined);
  menu = false;
});

test("Clipping requires a running recording outside performance and typing", () => {
  const record = [0, 0, true, false];
  const clip = key("C", { ctrlKey: true, shiftKey: true, code: "KeyC" });
  assert.equal(globalShortcut(clip, { record }, false, false, false), "clip");
  assert.equal(globalShortcut(clip, { record }, false, false, true), undefined);
  for (const options of [
    { repeat: true },
    { target: new globalThis.HTMLInputElement() },
    { altKey: true },
  ])
    assert.equal(
      globalShortcut({ ...clip, ...options }, { record }, false, false, false),
      undefined,
    );
  record[3] = true;
  assert.equal(
    globalShortcut(clip, { record }, false, false, false),
    undefined,
  );
});

test("Only plain deck keys can address the upper layer and only when visible", () => {
  const upper = key("K", { ctrlKey: true, altKey: true, shiftKey: true });
  assert.equal(deskShortcut(upper, decks).i, 7);
  assert.equal(deskShortcut(upper, decks.slice(0, 4)), undefined);
  assert.equal(
    deskShortcut({ ...upper, getModifierState: () => true }, decks),
    undefined,
  );
  assert.equal(deskShortcut({ ...upper, key: "x" }, decks), undefined);
  assert.equal(deskShortcut({ ...upper, repeat: true }, decks), undefined);
});

test("Search arrows move through songs, range arrows stay with the input", () => {
  const target = new globalThis.HTMLInputElement();
  target.label = "Search";
  assert.equal(
    deskShortcut(key("ArrowDown", { target }), decks).id,
    "nextTrack",
  );
  assert.equal(deskShortcut(key("a", { target }), decks), undefined);
  assert.equal(deskShortcut(key("Enter", { target }), decks), undefined);
  assert.ok(target.blurred);
  target.label = "";
  target.type = "range";
  assert.equal(deskShortcut(key("ArrowUp", { target }), decks), undefined);
  assert.equal(deskShortcut(key("a", { target }), decks).i, 0);
});

function perform(k, d, c) {
  return deckAction(deskShortcut(key(k), decks).id, d, c);
}

test("Paired deck controls preserve cue, jump, nudge and crossfader polarity", () => {
  const deck = { length: 200, playing: true };
  for (const [keys, change, value] of [
    ["al", "pause", 0],
    ["sk", "cue_on", 0],
    ["qo", "toggle_loop", 4],
    ["eu", "jump", -8],
    ["wi", "jump", 8],
    ["cb", "nudge", -0.04],
    ["vn", "nudge", 0.04],
    ["zm", "toggle_fader", 0],
    ["[", "cross", 0.4],
    ["]", "cross", 0.6],
  ])
    for (const k of keys)
      assert.deepEqual(perform(k, deck, 0.5), {
        op: "control",
        change,
        value,
      });
  assert.equal(perform("c", { length: 0 }, 0.5), undefined);
  assert.equal(perform("a", {}, 0.5).change, "play");
  assert.equal(perform("x", deck, 0.5).op, "bass");
  for (const k of "dj") assert.equal(perform(k, deck, 0.5).op, "phones");
});

test("saved shortcuts move the action, all its layers and no typing or conflicting imports", () => {
  const values = {
    "shortcut.deckPlayLeft": "KeyP",
    "shortcut.settings": "Ctrl+KeyO",
    "shortcut.search": "KeyT",
    "shortcut.load8": "Ctrl+Digit1",
    "shortcut.pane1": "Ctrl+Digit2",
  };
  const map = bindings((k) => values[k]);
  const play = deskShortcut(
    key("p", { ctrlKey: true, altKey: true, shiftKey: true }),
    decks,
    map,
  );
  assert.equal(play.i, 6);
  assert.equal(deckAction(play.id, {}, 0.5).change, "play");
  assert.equal(deskShortcut(key("a"), decks, map), undefined);
  assert.equal(
    globalShortcut(key(",", { ctrlKey: true }), {}, false, false, false, map),
    undefined,
  );
  assert.equal(
    globalShortcut(key("o", { ctrlKey: true }), {}, false, false, false, map),
    "settings",
  );
  assert.equal(
    globalShortcut(key("t"), {}, false, false, false, map),
    "quick-find",
  );
  assert.equal(
    globalShortcut(
      key("t", { target: new globalThis.HTMLInputElement() }),
      {},
      false,
      false,
      false,
      map,
    ),
    undefined,
  );
  assert.equal(
    globalShortcut(key("2", { ctrlKey: true }), {}, false, false, false, map),
    0,
  );
  assert.equal(
    deskShortcut(key("1", { ctrlKey: true }), decks, map).id,
    "load8",
  );
  assert.equal(
    deskShortcut(
      key("p"),
      decks,
      bindings((k) => (k === "voice.key" ? "KeyP" : values[k])),
    ),
    undefined,
  );
});
