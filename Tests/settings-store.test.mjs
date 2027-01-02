import pkg from "../package.json" with { type: "json" };
import assert from "node:assert/strict";
import test from "node:test";
import { fakeSettings } from "./fake-settings.mjs";
import {
  canUndoSettingsChange,
  chosen,
  defaultFor,
  followDesk,
  getChosenSettingNames,
  getSetting,
  markNotesShown,
  openSettings,
  readHistory,
  resetSettings,
  seen,
  setSetting,
  setSettings,
  settingsSaved,
  touchSetting,
  undoSettingsChange,
} from "../src/settings-store.ts";

function fixture() {
  const map = new Map();
  const storage = {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => map.set(key, value),
  };
  const calls = [];
  const handle = (op) => {
    calls.push(structuredClone(op));
    return fakeSettings(op, storage);
  };
  const edit = (fn) => {
    const next = fakeSettings({}, storage);
    fn(next);
    storage.setItem("test.settings", JSON.stringify(next));
  };
  const open = (query = handle) =>
    openSettings(async (op) => query(op), storage);
  return { calls, handle, open, edit, storage };
}

test("only a real choice counts, including a return to the default", async () => {
  const f = fixture();
  await f.open();
  const n = f.calls.length;
  setSetting("record.performance", false);
  setSettings({ "view.zoom": 128, "usage.settings": true, previews: false });
  assert.equal(f.calls.length, n);
  assert.deepEqual(getChosenSettingNames(), []);
  setSetting("record.performance", true, undefined, true);
  await settingsSaved();
  assert.equal(chosen("record.performance"), false);
  assert.equal(getSetting("record.performance"), true);
  setSettings({ "record.performance": false, "room.listed": true });
  await settingsSaved();
  assert.equal(chosen("record.performance"), true);
  assert.deepEqual(getChosenSettingNames(), ["record.performance"]);
  await resetSettings([
    "record.performance",
    "room.listed",
    "previews",
    "usage.settings",
  ]);
  assert.equal(chosen("record.performance"), false);
  assert.equal(getSetting("room.listed"), true);
  assert.deepEqual(f.calls.at(-1), { clear: ["record.performance"] });
  assert.deepEqual(getChosenSettingNames(), []);
});

test("seeing a page and editing external settings are independent of choice and notes", async () => {
  const f = fixture();
  await f.open();
  f.edit(({ about }) => {
    about.shown = "0.8.0";
    about.told = [{ id: "0.8.1-columns", old: {} }];
  });
  await f.open();
  seen("decks");
  await settingsSaved();
  seen("decks");
  touchSetting("record.performance");
  assert.deepEqual(readHistory().seen, { decks: pkg.version });
  assert.deepEqual(readHistory().touched, []);
  touchSetting("updates.ask");
  await settingsSaved();
  touchSetting("updates.ask");
  assert.deepEqual(readHistory().touched, ["updates.ask"]);
  assert.deepEqual(getChosenSettingNames(), []);
  assert.equal(f.calls.filter((op) => op.seen).length, 1);
  assert.equal(f.calls.filter((op) => op.touch).length, 1);
  assert.equal(readHistory().shown, "0.8.0");
  await markNotesShown();
  assert.equal(readHistory().shown, pkg.version);
  assert.equal(canUndoSettingsChange("0.8.1-columns"), true);
  await f.open();
  assert.equal(canUndoSettingsChange("0.8.1-columns"), true);
});

test("a stalled desk coalesces a drag and retains later edits in order", async () => {
  const f = fixture();
  let release;
  const blocked = new Promise((resolve) => {
    release = resolve;
  });
  await f.open(async (op) => {
    if (op.set) await blocked;
    return f.handle(op);
  });
  for (const v of [32, 40, 48, 56, 64, 80])
    setSetting("view.zoom", v, "keyboard.stack");
  assert.equal(getSetting("view.zoom", "keyboard.stack"), 80);
  setSetting("view.waveColor", "rgb", undefined, true);
  setSetting("view.waveColor", "deck");
  release();
  await settingsSaved();
  assert.deepEqual(
    f.calls.filter((op) => op.set),
    [
      { set: { "view.zoom@keyboard.stack": 32 }, app: false },
      { set: { "view.zoom@keyboard.stack": 80 }, app: false },
      { set: { "view.waveColor": "rgb" }, app: true },
      { set: { "view.waveColor": "deck" }, app: false },
    ],
  );
  await f.open();
  assert.equal(getSetting("view.zoom", "keyboard.stack"), 80);
  assert.equal(
    getSetting("view.zoom", "controller.stack"),
    defaultFor("view.zoom@controller.stack"),
  );
  assert.deepEqual(getChosenSettingNames(), ["view.waveColor", "view.zoom"]);
});

test("a failed write reverts its preview and later writes still work", async () => {
  const f = fixture();
  let fail = true;
  await f.open((op) => {
    if (fail && op.set) {
      fail = false;
      throw Error("denied");
    }
    return f.handle(op);
  });
  setSetting("record.performance", true);
  assert.equal(getSetting("record.performance"), true);
  await assert.rejects(settingsSaved(), /denied/);
  assert.equal(getSetting("record.performance"), false);
  assert.equal(chosen("record.performance"), false);
  setSetting("record.performance", true);
  await settingsSaved();
  assert.equal(getSetting("record.performance"), true);
});

test("Undo restores all previous panes, protecting edits and retained choices", async () => {
  const f = fixture();
  await f.open();
  const custom = { fields: ["rating", "album"], numbers: false };
  const retained = { fields: ["kind"], numbers: true };
  const old = { fields: ["artist", "key", "bpm", "plays"], numbers: true };
  const id = "0.8.1-columns";
  f.edit(({ about, values }) => {
    about.told = [{ id, old: { "browse.columns@1": custom } }];
    values["browse.columns@3"] = retained;
  });
  await f.open();
  assert.equal(canUndoSettingsChange(id), true);
  await undoSettingsChange(id);
  assert.deepEqual(
    [0, 1, 2, 3].map((i) => getSetting("browse.columns", String(i))),
    [old, custom, old, retained],
  );
  assert.deepEqual(getChosenSettingNames(), ["browse.columns"]);
  assert.equal(canUndoSettingsChange(id), false);
  f.edit(({ about }) => {
    about.told[0].changed = true;
  });
  await f.open();
  await resetSettings(["browse.columns@1"]);
  assert.equal(canUndoSettingsChange(id), false);
  await undoSettingsChange(id);
  assert.deepEqual(
    getSetting("browse.columns", "1"),
    defaultFor("browse.columns@1"),
  );
});

test("an unavailable native feature cannot expose Undo or run its commands in another build", async () => {
  const f = fixture();
  await f.open();
  const id = "0.8.1-jog-media";
  f.edit(({ about, values }) => {
    about.told = [{ id, old: {} }];
    values["midi.jog_media"] = false;
  });
  await f.open();
  const before = f.calls.length;
  assert.equal(canUndoSettingsChange(id), false);
  await undoSettingsChange(id);
  await resetSettings(["midi.jog_media"]);
  assert.equal(f.calls.length, before);
});

test("cue stops reset through all native controls before clearing choices", async () => {
  const f = fixture();
  const defaults = {
    stop_memory: true,
    stop_hot: true,
    stop_loops: true,
    stop_sections: true,
    stop_phrases: true,
    stop_notes: true,
  };
  const keys = Object.keys(defaults);
  await f.open();
  f.edit((s) => {
    Object.assign(s.defaults, defaults);
    for (const k of keys) s.values[k] = !defaults[k];
  });
  await f.open();
  const sent = [];
  let block = true;
  globalThis.window = {
    __TAURI_INTERNALS__: {
      invoke: async (_, { req }) => {
        sent.push(req);
        assert.ok(!f.calls.some((op) => op.clear));
        if (block) throw Error("busy");
      },
    },
  };
  try {
    await assert.rejects(resetSettings(keys), /busy/);
    assert.ok(keys.every(chosen));
    block = false;
    sent.length = 0;
    await resetSettings(keys);
    assert.deepEqual(
      sent,
      keys.map((setting) => ({
        cmd: "deck_setting",
        setting,
        on: defaults[setting],
      })),
    );
    assert.deepEqual(f.calls.at(-1).clear, keys);
    assert.equal(keys.some(chosen), false);
    for (const key of keys) assert.equal(getSetting(key), defaults[key]);
  } finally {
    delete globalThis.window;
  }
});

test("a native reset asks its ordinary guard before clearing a choice", async () => {
  const f = fixture();
  await f.open();
  f.edit((s) => {
    s.defaults["midi.jog_media"] = true;
    s.values["midi.jog_media"] = false;
  });
  await f.open();
  const requests = [];
  let allowed = false;
  globalThis.window = {
    __TAURI_INTERNALS__: {
      invoke: async (cmd, { req }) => {
        assert.equal(cmd, "request");
        requests.push(req);
        if (!allowed) throw Error("control check");
      },
    },
  };
  try {
    await assert.rejects(resetSettings(["midi.jog_media"]), /control check/);
    assert.equal(getSetting("midi.jog_media"), false);
    assert.equal(chosen("midi.jog_media"), true);
    assert.deepEqual(requests[0], {
      cmd: "midi_options",
      settings: { jog_media: true },
    });
    assert.ok(!f.calls.some((op) => op.clear));
    allowed = true;
    await resetSettings(["midi.jog_media"]);
    assert.equal(chosen("midi.jog_media"), false);
    assert.equal(getSetting("midi.jog_media"), true);
  } finally {
    delete globalThis.window;
  }
});

test("Undo leaves review following the desk, except for its own previous value", async () => {
  const f = fixture();
  await f.open();
  const id = "0.8.2-playhead";
  f.edit(({ about }) => {
    about.told = [{ id, old: { "view.playhead@review.mix": 40 } }];
  });
  await f.open();
  await undoSettingsChange(id);
  assert.equal(canUndoSettingsChange(id), false);
  assert.equal(getSetting("view.playhead@review.stack"), 50);
  assert.equal(getSetting("view.playhead@review.mix"), 40);
  setSetting("view.playhead", 20, "keyboard.stack");
  await settingsSaved();
  assert.equal(getSetting("view.playhead@review.stack"), 20);
});

test("review follows the desk except for what is chosen in review", async () => {
  const f = fixture();
  await f.open();
  setSettings({
    "view.transport@controller.mix": "minimal",
    "view.pads@controller.mix": false,
    "view.locked@controller": true,
  });
  followDesk("controller");
  try {
    assert.equal(getSetting("view.transport@review.mix"), "minimal");
    assert.equal(getSetting("view.pads@review.mix"), false);
    assert.equal(getSetting("view.locked@review"), true);
    assert.equal(chosen("view.pads@review.mix"), false);
    setSettings({ "view.pads@review.mix": true });
    await settingsSaved();
    assert.equal(getSetting("view.pads@review.mix"), true);
    assert.equal(getSetting("view.pads@controller.mix"), false);
    await resetSettings(["view.pads@review.mix"]);
    assert.equal(getSetting("view.pads@review.mix"), false);
    // Review picked as the preset of the desk has its own defaults.
    followDesk("review");
    assert.equal(getSetting("view.waveHeight@review.stack"), 238);
  } finally {
    followDesk("keyboard");
  }
});
