import assert from "node:assert/strict";
import test from "node:test";
import { URL } from "node:url";
import { readFileSync } from "node:fs";
import changes from "../src/settings-changes.json" with { type: "json" };
import before from "./settings-0.8.0.json" with { type: "json" };
import { rules } from "../src/settings-registry.ts";
import {
  accepts,
  defaultValue,
  firstReading,
  layoutKey,
  same,
  settingKeys,
  validScope,
} from "../src/settings-values.ts";

const version = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf8"),
).version;
const parts = (v) => v.split(".").map(Number);
function later(a, b) {
  const v = parts(a),
    limit = parts(b);
  const i = v.findIndex((x, i) => x !== limit[i]);
  return i >= 0 && v[i] > limit[i];
}

function changedSetting(r) {
  const row = rules[r.key.split("@")[0]];
  assert.ok(
    row &&
      !row.hold &&
      !row.external &&
      (row.native || Object.hasOwn(row, "default")),
    r.id,
  );
  if (r.key.includes("@")) assert.ok(validScope(r.key), r.key);
  if (r.unseen) assert.ok(row.page, r.key);
  return row;
}

function checkTransition(r, row) {
  assert.ok(["untouched", "everyone", undefined].includes(r.for), r.id);
  assert.ok(["same", "chosen", "default", undefined].includes(r.after), r.id);
  if (r.for === "everyone" && !r.tell) assert.ok(r.why?.trim(), r.id);
  if (r.tell) assert.ok(Object.hasOwn(r, "was"), r.id);
  if (r.after === "chosen") assert.ok(Object.hasOwn(r, "value"), r.id);
  if (Object.hasOwn(r, "value")) {
    // The desk writes a value without a page to every page.
    if (row.per && row.per !== "page") assert.ok(r.key.includes("@"), r.id);
    if (row.native) assert.equal(typeof r.value, typeof r.was, r.id);
    else assert.ok(accepts(settingKeys(r.key)[0], r.value), r.id);
  }
  if (r.tell && !["boolean", "number"].includes(typeof r.was))
    assert.ok(r.says?.length === 2 && r.says.every((s) => s.trim()), r.id);
}

test("all change rules name real settings and describe a released transition", () => {
  const seen = new Set();
  for (const r of changes) {
    const m = /^(\d+\.\d+\.\d+)-[a-z0-9-]+$/.exec(r.id);
    assert.ok(m, r.id);
    assert.ok(!seen.has(r.id), r.id);
    seen.add(r.id);
    assert.ok(!later(m[1], version), r.id);
    checkTransition(r, changedSetting(r));
  }
});

test("every changed window default has the correct 0.8.0 value for migration and Undo", () => {
  function check(key, old) {
    if (key === "labs.dropPreview" || key === "labs.discover") {
      assert.equal(rules[key], undefined, "Available directly in the library");
      return;
    }
    if (key === "room.cursors") {
      check("room.shareCursor", old);
      check("room.showCursors", old);
      return;
    }
    assert.ok(rules[key.split("@")[0]], key);
    const current = defaultValue(key);
    assert.ok(accepts(key, current), key);
    if (same(current, old)) return;
    const row = changes.find(
      (r) =>
        (r.key === key || key.startsWith(r.key + "@")) &&
        Object.hasOwn(r, "was"),
    );
    assert.deepEqual(row?.was, old, key);
  }
  for (const [page, values] of Object.entries(before.layout.pages)) {
    const [preset, view] = page.split(".");
    assert.equal(values.length, before.layout.keys.length);
    before.layout.keys.forEach((key, i) => {
      if (key === "link" || key === "readAhead")
        assert.equal(rules["view." + key], undefined);
      else check(layoutKey(key, preset, view), values[i]);
    });
  }
  for (const [name, value] of Object.entries(before.other))
    for (const key of settingKeys(name))
      check(key, key === "obs.width@orbit" ? 1920 : value);
});

function legacy(entries) {
  const data = new Map(
    Object.entries(entries).map(([k, v]) => [
      k,
      typeof v === "string" ? v : JSON.stringify(v),
    ]),
  );
  return { getItem: (k) => data.get(k) ?? null };
}

test("all five saved waveform monitor positions survive the first reading", () => {
  for (const dock of ["off", "bars", "bars-left", "left", "right"]) {
    const { first } = firstReading(legacy({ "selecta-program-dock": dock }));
    assert.equal(first["visuals.dock"], dock);
  }
});

test("a first reading distinguishes explicit defaults, per-pane choices and the last layout in use", () => {
  const controls = {
    policy: "assist",
    live: true,
    assisted: true,
    start: "nonsense",
  };
  const { first, retained, from } = firstReading(
    legacy({
      "selecta-desktop.desk.2.preset": "review",
      "selecta-desktop.desk.2": {
        mode: "stack",
        pages: { stack: { waveColor: "deck", deckCount: 8, zoom: 16 } },
      },
      "selecta-desktop.desk.2.controller": "{broken",
      "selecta-desktop.desk.2.review": {
        mode: "mix",
        pages: {
          stack: { zoom: 4, locked: false, waveColor: "3band", height: -20 },
          mix: {
            zoom: 8,
            locked: true,
            waveColor: "rgb",
            deckCount: 2,
            ignore: "unknown",
            link: true,
          },
        },
      },
      "selecta-live-load": "0",
      "selecta-control-choices-v1": controls,
      "selecta-desktop.auto-record": "1",
      "selecta-desktop.browser.2": {
        mode: "quad",
        panes: [
          { pct: "6", search: "x", fields: ["artist", "key", "bpm", "plays"] },
          {
            pct: "5",
            sideHidden: true,
            fields: ["artist", "edit", "key", "artist"],
            numbers: false,
          },
          { columns: { fields: ["year"], numbers: false } },
        ],
      },
    }),
  );
  assert.equal(from, "0.8.0");
  assert.deepEqual(first, {
    "view.zoom@review.stack": 4,
    "view.waveColor": "rgb",
    "view.deckCount": 2,
    "view.locked@review": true,
    "load.mode": false,
    "load.assisted": true,
    "record.auto": true,
    "browse.split": "quad",
    "browse.pct@1": "5",
    "browse.sideHidden@1": true,
    "browse.columns@1": { fields: ["artist", "key"], numbers: false },
  });
  assert.deepEqual(retained, {
    "browse.columns@2": { fields: ["year"], numbers: false },
  });
  assert.equal(firstReading(legacy({})).from, null);
});

test("an old cursor opt-out keeps both sharing and display off", () => {
  const { first } = firstReading(legacy({ "selecta.roomPointers": "off" }));
  assert.equal(first["room.shareCursor"], false);
  assert.equal(first["room.showCursors"], false);
});
test("malformed fields, consent, devices and per-person data stay out of the import", () => {
  const { first } = firstReading(
    legacy({
      "selecta-voice": {
        key: "F13",
        ready: true,
        volume: -99,
        mode: "voice",
        speakers: true,
        output: { id: "example" },
        people: { a: { volume: 1 } },
        anywhere: false,
      },
      "selecta-room-defaults": {
        name: "Example",
        listed: false,
        openControl: false,
      },
      "selecta-startup-room-v1": { version: 1, dj: "" },
      "selecta.monitor.v1": { beats: 32, pair: 90, width: 1.75 },
      "selecta.usage.v1": { enabled: true, named: true },
      "selecta-update-ask": "off",
      "selecta.text.v1": "not a number",
      "selecta-desktop.auto-record": "x",
      "selecta-desktop.performance": "yes",
      "selecta.roomPointers": "yes",
      "selecta-hide-reactions": "false",
      "selecta-desktop.missing-tracks": "null",
      "selecta-visual-snap": "unknown",
      "selecta-desktop.recording-format": "unknown",
      "selecta.deckPresentation": ["full", "unknown", "auto", "compact"],
    }),
  );
  assert.deepEqual(first, {
    "voice.key": "F13",
    "voice.mode": "voice",
    "voice.speakers": true,
    "voice.anywhere": false,
    "room.openControl": false,
    "headset.beats": 32,
    "headset.width": 1.75,
    "deckPresentation@0": "full",
    "deckPresentation@3": "compact",
  });
});

test("window writes reject out-of-range values, wrong scopes and guarded controls", () => {
  for (const [k, v] of [
    ["view.zoom", 8],
    ["view.zoom@review.stack", 123],
    ["view.height@practice.mix", 900],
    ["view.locked@practice.stack", true],
    ["voice.key", "ControlRight"],
    ["browse.columns@4", { fields: [], numbers: false }],
    ["browse.columns@0", { fields: ["unknown"], numbers: true }],
    ["deckPresentation@8", "auto"],
    ["headset.pair", 1.5],
    ["record.auto", "yes"],
    ["updates", true],
    ["usage.settings", true],
    ["sync", true],
    ["last", []],
  ])
    assert.ok(!accepts(k, v), k);
});
