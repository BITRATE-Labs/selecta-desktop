import test from "node:test";
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import spec from "../src/profile-storage.json" with { type: "json" };
import {
  flushProfileStorage,
  installProfileStorage,
  installTrackStorage,
  isTrackStorageKey,
  onProfileStorageFlush,
  profileStorage,
  trackStorage,
  validateProfileStorage,
} from "../src/profile-storage.ts";
import { firstReading } from "../src/settings-values.ts";
import {
  localStorage as activeStorage,
  selectWindowStorage,
  windowStorageFor,
} from "../src/window-storage.ts";

function storage(initial = {}) {
  const entries = new Map(Object.entries(initial));
  const keys = [...entries.keys()];
  return {
    get length() {
      return keys.length;
    },
    key: (i) => keys[i] ?? null,
    getItem: (k) => entries.get(k) ?? null,
    setItem(k, v) {
      if (!entries.has(k)) keys.push(k);
      entries.set(k, v);
    },
    removeItem(k) {
      if (entries.delete(k)) keys.splice(keys.indexOf(k), 1);
    },
    entries: () => Object.fromEntries(entries),
  };
}

const driver = spec.outputPrefix + "USB Audio";
const phrase = spec.phrasePrefix + "af".repeat(32);
const ui = {
  "selecta.favoriteTracks.v1": '["track-b"]',
  "selecta.hiddenTracks.v1": '["track-a"]',
  "selecta-setup-v1": "done",
  "selecta-room-name": "DJ",
  "selecta-dj-color": "#2468ac",
  "selecta-desktop.desk.2.preset": "controller",
  "selecta-desktop.desk.2.mode": "browse",
  "selecta-desktop.desk.2.controller.mode": "mix",
  "selecta-desktop.desk.2.review.mode": "stack",
  "selecta-desktop.desk.2.practice.mode": "mix",
  "selecta-wave-color": "chosen",
  "selecta-listen-view": "simple",
  "selecta-update-ask": "off",
  "selecta-monitor-venue": "simple",
  "selecta-last-room-title-v2": "",
  [driver]: JSON.stringify({
    device: JSON.stringify(["USB Audio", 1, 48000, ["L", "R"]]),
    master: 0,
    phones: null,
    booth: null,
    frames: 128,
  }),
};
const playlists = {
  "selecta-desktop.browser.2": "{}",
  "selecta-desktop.browser.2.state": '{"active":1}',
  "selecta-playlist-pins": '["list-a"]',
};
const tracks = {
  "selecta-track-tags-v1": '[["track-a",{"key":"9A"}]]',
  "selecta-mix-marks-v1": "[]",
  "selecta.gridReviews.v1": "[]",
  "selecta-drop-offsets-v2": "[]",
  "selecta-drop-offsets-v3": "[]",
  [phrase]: "[]",
};
const excluded = [
  "selecta.usage.v1",
  "selecta.vrdex.profile.v1",
  "selecta-desktop.keep.member",
  "selecta-voice",
  "selecta-voice-devices",
  "selecta-camera",
  "selecta.titleLogo",
  "selecta-startup-room-v1",
  "selecta-room-defaults",
  "selecta.asio.opening.v1",
  "selecta.asio.connect.v1.FLX4",
  "selecta-recording-labels-v1",
  "selecta-recording-labels-v2",
  "selecta-reviewed-sets-v1",
  "selecta-desktop.desk.2",
  "selecta-desktop.desk.2.other.mode",
  "selecta.hiddenTracks.v1.extra",
  "selecta.favoriteTracks.v1.extra",
  "selecta.unknown",
  "unrelated",
  "__proto__",
  "constructor",
];

test("a new profile leaves first launch and legacy settings migration untouched", () => {
  const fresh = storage();
  installProfileStorage(fresh, {});
  assert.deepEqual(fresh.entries(), {});
  installTrackStorage(fresh, tracks);
  assert.deepEqual(fresh.entries(), tracks);
  assert.deepEqual(firstReading(fresh), {
    first: {},
    retained: {},
    from: null,
  });
  assert.equal(fresh.getItem("selecta-setup-v1"), null);
  assert.equal(fresh.getItem("selecta-desktop.desk.2.preset"), null);
});

test("duplicate keeps personal preferences and copies playlist views only on request", () => {
  const source = storage({
    ...ui,
    ...playlists,
    ...tracks,
    ...Object.fromEntries(excluded.map((k) => [k, "omitted"])),
  });
  assert.deepEqual(profileStorage(source, false), ui);
  assert.deepEqual(trackStorage(source), tracks);
  assert.throws(() => installProfileStorage(storage(), tracks));
  assert.throws(() => installTrackStorage(storage(), ui));
  assert.throws(() => installTrackStorage(storage(), playlists));
  const complete = profileStorage(source, true);
  assert.deepEqual(complete, { ...ui, ...playlists });
  assert.throws(() => validateProfileStorage(complete, false));
  validateProfileStorage(ui, false);
  const copy = storage();
  installProfileStorage(copy, complete);
  assert.deepEqual(copy.entries(), complete);
  copy.setItem("selecta-room-name", "Another DJ");
  copy.removeItem("selecta.hiddenTracks.v1");
  copy.removeItem("selecta.favoriteTracks.v1");
  assert.equal(
    source.getItem("selecta.favoriteTracks.v1"),
    ui["selecta.favoriteTracks.v1"],
  );
  assert.equal(source.getItem("selecta-room-name"), "DJ");
  assert.equal(
    source.getItem("selecta.hiddenTracks.v1"),
    ui["selecta.hiddenTracks.v1"],
  );
});

test("changing profiles carries track edits and removals while keeping each playlist and Hidden view", () => {
  const original = storage({
    ...ui,
    ...playlists,
    ...tracks,
    unrelated: "keep",
  });
  const fresh = storage();
  installTrackStorage(fresh, trackStorage(original));
  assert.deepEqual(profileStorage(fresh, true), {});
  fresh.setItem("selecta-playlist-pins", '["list-b"]');
  fresh.setItem("selecta-track-tags-v1", '[["track-a",{"key":"3A"}]]');
  fresh.removeItem("selecta-drop-offsets-v2");
  fresh.removeItem(phrase);
  const changes = trackStorage(fresh);
  installTrackStorage(original, changes);
  assert.deepEqual(original.entries(), {
    ...ui,
    ...playlists,
    ...changes,
    unrelated: "keep",
  });
  assert.equal(original.getItem("selecta-drop-offsets-v2"), null);
  assert.equal(original.getItem(phrase), null);
  assert.equal(
    original.getItem("selecta-track-tags-v1"),
    '[["track-a",{"key":"3A"}]]',
  );
  assert.equal(fresh.getItem("selecta.hiddenTracks.v1"), null);
  assert.equal(fresh.getItem("selecta.favoriteTracks.v1"), null);
  installTrackStorage(original, {});
  assert.deepEqual(original.entries(), {
    ...ui,
    ...playlists,
    unrelated: "keep",
  });
  installTrackStorage(fresh, trackStorage(original));
  assert.deepEqual(fresh.entries(), { "selecta-playlist-pins": '["list-b"]' });
});

test("an interrupted track replacement restores removed, overwritten and newly added keys", () => {
  const prior = {
    ...ui,
    ...playlists,
    [phrase]: "[]",
    "selecta-drop-offsets-v2": "[]",
    "selecta-mix-marks-v1": '[[{"id":"a","at":128,"favorite":true}]]',
    "selecta.gridReviews.v1": "[]",
  };
  const next = {
    "selecta-mix-marks-v1": "[]",
    "selecta-drop-offsets-v3": "[]",
    "selecta.gridReviews.v1": '[["a","changed"]]',
    "selecta-track-tags-v1": tracks["selecta-track-tags-v1"],
  };
  const target = storage(prior);
  const { setItem, removeItem } = target;
  target.setItem = (key, value) => {
    if (key === "selecta-track-tags-v1") throw Error("Quota exceeded");
    setItem(key, value);
  };
  assert.throws(() => installTrackStorage(target, next), /Quota/);
  assert.deepEqual(target.entries(), prior);
  target.setItem = setItem;
  target.removeItem = (key) => {
    if (key === "selecta-drop-offsets-v2") throw Error("Write blocked");
    removeItem(key);
  };
  assert.throws(() => installTrackStorage(target, next), /blocked/);
  assert.deepEqual(target.entries(), prior);
  target.removeItem = removeItem;
  installTrackStorage(target, next);
  assert.deepEqual(target.entries(), { ...ui, ...playlists, ...next });
  target.setItem = target.removeItem = () => assert.fail("Repeated write");
  installTrackStorage(target, next);
});

test("invalid, oversized and unreadable snapshots cannot erase existing track edits", () => {
  const target = storage(tracks);
  const oversized = { [phrase]: "x".repeat(spec.maxBytes) };
  const many = Object.fromEntries(
    Array.from({ length: spec.maxEntries + 1 }, (_, i) => [
      spec.phrasePrefix + i.toString(16).padStart(64, "0"),
      "[]",
    ]),
  );
  for (const invalid of [
    null,
    [],
    { [phrase]: 0 },
    { ...tracks, ...ui },
    oversized,
    many,
  ]) {
    assert.throws(() => installTrackStorage(target, invalid));
    assert.deepEqual(target.entries(), tracks);
  }
  for (const invalid of [oversized, many]) {
    assert.throws(() => trackStorage(storage(invalid)));
  }
  target.getItem = () => {
    throw Error("Storage blocked");
  };
  assert.throws(() => trackStorage(target), /blocked/);
  assert.throws(() => installTrackStorage(target, {}), /blocked/);
  assert.deepEqual(target.entries(), tracks);
});

test("a shared browser store is enumerated once and only approved values are read", () => {
  let scans = 0;
  const store = {
    keys() {
      scans++;
      return [
        ...excluded,
        ...Object.keys(ui),
        ...Object.keys(playlists),
        ...Object.keys(tracks),
      ];
    },
    getItem(key) {
      assert.ok(Object.hasOwn(ui, key));
      return ui[key];
    },
  };
  assert.deepEqual(profileStorage(store, false), ui);
  assert.equal(scans, 1);
});

test("browser profiles have their own preferences and edit the same original tracks", (t) => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const origin = storage({ ...ui, ...playlists, ...tracks });
  Object.defineProperty(globalThis, "localStorage", {
    value: origin,
    configurable: true,
  });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, "localStorage", previous);
    else delete globalThis.localStorage;
  });
  const original = windowStorageFor("default");
  const fresh = windowStorageFor("fresh");
  const duplicate = windowStorageFor("copy");
  installProfileStorage(fresh, {});
  installProfileStorage(duplicate, profileStorage(original, true));
  assert.throws(() => duplicate.setItem(phrase, "[]"));
  selectWindowStorage("copy");
  assert.deepEqual(trackStorage(activeStorage), tracks);
  activeStorage.removeItem(phrase);
  activeStorage.setItem("selecta-track-tags-v1", "[]");
  assert.equal(origin.getItem(phrase), null);
  assert.equal(origin.getItem("selecta-track-tags-v1"), "[]");
  assert.deepEqual(profileStorage(activeStorage, true), {
    ...ui,
    ...playlists,
  });
  assert.equal(duplicate.getItem("selecta-setup-v1"), "done");
  assert.deepEqual(firstReading(fresh), {
    first: {},
    retained: {},
    from: null,
  });
  duplicate.setItem("selecta-room-name", "Another DJ");
  fresh.setItem("selecta-room-name", "New DJ");
  assert.deepEqual(profileStorage(original, true), { ...ui, ...playlists });
  assert.equal(
    windowStorageFor("copy").getItem("selecta-room-name"),
    "Another DJ",
  );
  assert.equal(
    windowStorageFor("fresh").getItem("selecta-room-name"),
    "New DJ",
  );
});

test("unknown keys, device grants and malformed dynamic names cannot be seeded", () => {
  const bad = [
    ...excluded,
    spec.outputPrefix,
    spec.outputPrefix + " ",
    spec.outputPrefix + "driver\n",
    spec.outputPrefix + "driver\x7f",
    spec.outputPrefix + "音".repeat(86),
    spec.phrasePrefix + "a".repeat(63),
    phrase + "0",
    spec.phrasePrefix + "g".repeat(64),
  ];
  const target = storage();
  for (const key of bad) {
    const seed = { ...ui, [key]: "omitted" };
    assert.deepEqual(profileStorage(storage(seed), true), ui);
    assert.throws(() => installProfileStorage(target, seed));
    assert.throws(() => installTrackStorage(target, { [key]: "omitted" }));
    assert.equal(isTrackStorageKey(key), false);
    assert.equal(target.length, 0);
  }
  const allowed = { [spec.outputPrefix + "é".repeat(128)]: "{}" };
  const legacy = { [spec.phrasePrefix + "AB".repeat(32)]: "[]" };
  assert.deepEqual(trackStorage(storage(legacy)), legacy);
  assert.deepEqual(profileStorage(storage(legacy), true), {});
  assert.deepEqual(profileStorage(storage(allowed), true), allowed);
  installProfileStorage(target, allowed);
  assert.deepEqual(target.entries(), allowed);
});

test("invalid values and collisions are rejected before anything changes", () => {
  const original = { unrelated: "keep", "selecta-room-name": "Existing" };
  const target = storage(original);
  for (const seed of [
    null,
    [],
    "bad",
    { ...ui, [driver]: 5 },
    { ...ui, [driver]: null },
    ui,
  ]) {
    assert.throws(() => installProfileStorage(target, seed));
    assert.deepEqual(target.entries(), original);
  }
});

test("the seed accepts plain data only and never evaluates accessor properties", () => {
  let accessed = false;
  const getter = Object.defineProperty({}, "selecta-room-name", {
    enumerable: true,
    get() {
      accessed = true;
      return "DJ";
    },
  });
  const target = storage();
  for (const seed of [
    getter,
    Object.create(ui),
    Object.defineProperty({}, "other", { value: "unknown" }),
    { [Symbol("other")]: "unknown" },
  ]) {
    assert.throws(() => installProfileStorage(target, seed));
  }
  assert.equal(accessed, false);
  assert.equal(target.length, 0);
  installProfileStorage(target, Object.assign(Object.create(null), ui));
  assert.deepEqual(target.entries(), ui);
});

test("a failed write rolls back new keys, and retry preserves pre-existing matching values", () => {
  const original = { unrelated: "keep", "selecta-setup-v1": "done" };
  const target = storage(original);
  const write = target.setItem;
  target.setItem = (key, value) => {
    if (key === "selecta-listen-view") throw Error("Quota exceeded");
    write(key, value);
  };
  assert.throws(() => installProfileStorage(target, ui));
  assert.deepEqual(target.entries(), original);
  target.setItem = write;
  installProfileStorage(target, ui);
  installProfileStorage(target, ui);
  assert.deepEqual(target.entries(), { ...original, ...ui });
});

test("size checks count serialized bytes and entry count in both directions", () => {
  const name = "selecta-playlist-pins";
  const budget =
    spec.maxBytes - Buffer.byteLength(JSON.stringify({ [name]: "" }));
  const exact = { [name]: "x".repeat(budget) };
  assert.deepEqual(profileStorage(storage(exact), true), exact);
  installProfileStorage(storage(), exact);
  const many = Object.fromEntries(
    Array.from({ length: spec.maxEntries }, (_, i) => [
      spec.outputPrefix + i,
      "[]",
    ]),
  );
  assert.deepEqual(profileStorage(storage(many), true), many);
  installProfileStorage(storage(), many);
  for (const invalid of [
    { [name]: "音".repeat(Math.ceil((budget + 1) / 3)) },
    { [name]: '"'.repeat(Math.ceil((budget + 1) / 2)) },
    { ...many, [driver]: "{}" },
  ]) {
    assert.throws(() => profileStorage(storage(invalid), true));
    const target = storage();
    assert.throws(() => installProfileStorage(target, invalid));
    assert.equal(target.length, 0);
  }
});

test("flush captures the latest mounted pane and propagates a failed save", () => {
  const source = storage();
  const key = "selecta-desktop.browser.2.state";
  const unmount = onProfileStorageFlush(() => source.setItem(key, "latest"));
  flushProfileStorage();
  assert.deepEqual(profileStorage(source, true), { [key]: "latest" });
  unmount();
  source.removeItem(key);
  const release = onProfileStorageFlush(() => {
    throw Error("Cannot save");
  });
  assert.throws(() => flushProfileStorage(), /Cannot save/);
  release();
  flushProfileStorage();
  assert.equal(source.length, 0);
});
