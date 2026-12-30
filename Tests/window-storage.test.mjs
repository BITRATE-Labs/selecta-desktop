import { test } from "node:test";
import assert from "node:assert/strict";
import {
  installProfileStorage,
  profileStorage,
  trackStorage,
} from "../src/profile-storage.ts";

// Separate module instances stand in for tabs sharing a single origin.
let count = 0;
const tab = () => import("../src/window-storage.ts?tab=" + ++count);

function replace(t, key, descriptor) {
  const prior = Object.getOwnPropertyDescriptor(globalThis, key);
  Object.defineProperty(globalThis, key, { configurable: true, ...descriptor });
  t.after(() => {
    if (prior) Object.defineProperty(globalThis, key, prior);
    else delete globalThis[key];
  });
}

function origin(t, entries = []) {
  const rows = new Map(entries);
  const writes = [];
  const area = {
    get length() {
      return rows.size;
    },
    key: (index) => [...rows.keys()][index] ?? null,
    getItem: (key) => rows.get(key) ?? null,
    setItem(key, value) {
      writes.push(key);
      rows.set(key, value);
    },
    removeItem(key) {
      writes.push(key);
      rows.delete(key);
    },
  };
  replace(t, "localStorage", { value: area });
  replace(t, "window", { value: new globalThis.EventTarget() });
  return { area, writes };
}

const name = "selecta-room-name";
const setup = "selecta-setup-v1";

test("import and tab selection leave blocked browser storage alone", async (t) => {
  let reads = 0;
  replace(t, "localStorage", {
    get() {
      reads++;
      throw Error("blocked");
    },
  });
  const app = await tab();
  app.selectWindowStorage("one");
  assert.equal(app.profileDatabase("selecta-visuals"), "selecta-visuals:one");
  assert.equal(reads, 0);
  assert.throws(() => app.localStorage.getItem(name), /blocked/);
  assert.equal(reads, 1);
});

test("the original desk keeps its existing keys and a fresh tab cannot migrate them", async (t) => {
  const legacy = "selecta-desktop.desk.2.preset";
  const { area, writes } = origin(t, [
    [setup, "done"],
    [legacy, "keyboard"],
    [name, "Original"],
  ]);
  const original = await tab();
  const fresh = await tab();
  fresh.selectWindowStorage("fresh");
  assert.equal(original.localStorage.getItem(legacy), "keyboard");
  assert.equal(
    original.profileDatabase("selecta-practice"),
    "selecta-practice",
  );
  assert.equal(fresh.localStorage.getItem(setup), null);
  assert.equal(fresh.localStorage.getItem(legacy), null);
  assert.equal(fresh.localStorage.length, 0);
  assert.deepEqual(writes, []);
  fresh.localStorage.setItem(name, "New");
  original.localStorage.setItem(name, "Updated");
  assert.equal(area.getItem(name), "Updated");
  assert.equal(fresh.localStorage.getItem(name), "New");
  assert.deepEqual(original.localStorage.keys(), [setup, legacy, name]);
  assert.equal(fresh.localStorage.key(0), name);
  assert.equal(fresh.localStorage.key(1), null);
  assert.throws(() => original.localStorage.removeItem(writes[0]), /Reserved/);
  original.localStorage.clear();
  assert.equal(fresh.localStorage.getItem(name), "New");
  assert.equal(original.localStorage.length, 0);
});

test("the desk migration and room defaults use only the selected profile", async (t) => {
  const oldHeat = "selecta.localHeat.legacy";
  const { area } = origin(t, [
    ["selecta-desktop.desk.2.preset", "keyboard"],
    ["selecta-room-defaults", JSON.stringify({ name: "Original room" })],
    [oldHeat, "original"],
  ]);
  const app = await import("../src/window-storage.ts");
  app.selectWindowStorage("fresh");
  app.localStorage.setItem(oldHeat, "stale");
  const { openSettings } = await import("../src/settings-store.ts");
  const { roomDefaults } = await import("../src/room-preferences.ts");
  const requests = [];
  await openSettings(async (op) => {
    requests.push(op);
    return { values: {}, defaults: {}, about: null, version: "" };
  });
  assert.equal(requests[1].from, null);
  assert.equal(roomDefaults().name, "");
  assert.equal(app.localStorage.getItem(oldHeat), null);
  assert.equal(area.getItem(oldHeat), "original");
  app.localStorage.setItem("selecta-last-room-title-v2", "New room");
  assert.equal(roomDefaults().name, "New room");
});

test("seeding another profile preserves the source and drops account and usage data", async (t) => {
  const { writes } = origin(t);
  const source = await tab();
  source.selectWindowStorage("one");
  const first = source.localStorage;
  first.setItem(name, "One");
  first.setItem(setup, "done");
  first.setItem("selecta.usage.v1", "private");
  first.setItem("selecta-desktop.keep.member", "queued");
  first.setItem("selecta-camera", "camera");
  const later = () => first.setItem(name, "Changed");
  const target = source.windowStorageFor("two");
  const seed = profileStorage(first, false);
  installProfileStorage(target, seed);
  const before = writes.length;
  installProfileStorage(target, seed);
  assert.equal(writes.length, before);
  const next = await tab();
  next.selectWindowStorage("two");
  assert.deepEqual(next.localStorage.keys().sort(), [name, setup].sort());
  later();
  assert.equal(first.getItem(name), "Changed");
  assert.equal(next.localStorage.getItem(name), "One");
  target.clear();
  assert.equal(next.localStorage.length, 0);
  assert.equal(first.getItem("selecta-desktop.keep.member"), "queued");
});

test("a tab cannot retarget later writes or collide with another profile ID", async (t) => {
  origin(t);
  const app = await tab();
  for (const id of ["", "a:b", "a/b", "../", null, "a".repeat(65)]) {
    assert.throws(() => app.selectWindowStorage(id), /Invalid profile/);
    assert.throws(() => app.windowStorageFor(id), /Invalid profile/);
  }
  const db = "selecta-recordings";
  assert.equal(app.profileDatabase(db, "two"), db + ":two");
  app.selectWindowStorage("one");
  app.selectWindowStorage("one");
  assert.throws(() => app.selectWindowStorage("two"), /Reload/);
  assert.equal(app.profileDatabase(db), db + ":one");
  assert.equal(app.profileDatabase(db, "default"), db);
});

const grid = "selecta.gridReviews.v1";
const offsets = "selecta-drop-offsets-v3";
const tags = "selecta-track-tags-v1";
const marks = "selecta-mix-marks-v1";

test("all browser setups share track edits but keep playlist and account state separate", async (t) => {
  const tracks = {
    [tags]: "tags",
    [marks]: "mixes",
    [grid]: "grids",
    [offsets]: "offsets",
    "selecta-drop-offsets-v2": "older",
    ["selecta-anatomy-v1:" + "a".repeat(64)]: "phrases",
  };
  const privateKeys = [
    "selecta-playlist-pins",
    "selecta-desktop.browser.2.state",
    "selecta.hiddenTracks.v1",
    "selecta.favoriteTracks.v1",
    "selecta.usage.v1",
    "selecta.vrdex.profile.v1",
    "selecta-desktop.keep.member",
    "selecta-anatomy-v1:member",
    "selecta-track-tags-v1.extra",
  ];
  const { area } = origin(t, Object.entries(tracks));
  const first = await tab();
  first.selectWindowStorage("default");
  const next = await tab();
  next.selectWindowStorage("other");
  for (const key of privateKeys) first.localStorage.setItem(key, "private");
  for (const key of privateKeys)
    assert.equal(next.localStorage.getItem(key), null);
  assert.deepEqual(trackStorage(next.localStorage), tracks);
  assert.deepEqual(profileStorage(next.localStorage, true), {});
  assert.equal(first.windowStorageFor("new").length, 0);
  next.localStorage.setItem(tags, "change");
  assert.equal(area.getItem(tags), "change");
  assert.equal(first.localStorage.getItem(tags), "change");
  next.localStorage.setItem(name, "Other");
  first.windowStorageFor("other").clear();
  assert.equal(next.localStorage.getItem(name), null);
  first.localStorage.clear();
  next.localStorage.clear();
  assert.deepEqual(trackStorage(next.localStorage), {
    ...tracks,
    [tags]: "change",
  });
  next.localStorage.removeItem(offsets);
  assert.equal(first.localStorage.getItem(offsets), null);
});

async function sharedTab() {
  const app = await import("../src/window-storage.ts");
  app.selectWindowStorage("fresh");
  return app;
}
const changed = (key) =>
  globalThis.window.dispatchEvent(
    Object.assign(new globalThis.Event("storage"), { key }),
  );

test("shared edits notify the right browser controls without refreshing identity", async (t) => {
  const { writes } = origin(t);
  const desktop = await tab();
  const app = await sharedTab();
  const { watchDjProfile } = await import("../src/vrdex-data.ts");
  const seen = [];
  const stopTags = app.watchTrackStorage(tags, () => seen.push("tags"));
  const stopMarks = app.watchTrackStorage(marks, () => seen.push("marks"));
  const stopProfile = watchDjProfile(() => seen.push("identity"));
  assert.equal(
    desktop.watchTrackStorage(tags, () => seen.push("desktop")),
    undefined,
  );
  changed(marks);
  changed(tags);
  changed(name);
  changed(grid);
  assert.deepEqual(seen, ["marks", "tags"]);
  app.localStorage.setItem(name, "New name");
  changed(writes.at(-1));
  globalThis.window.dispatchEvent(new globalThis.Event("selecta-profile"));
  stopTags();
  stopMarks();
  stopProfile();
  changed(null);
  globalThis.window.dispatchEvent(new globalThis.Event("selecta-profile"));
  assert.deepEqual(seen, ["marks", "tags", "identity", "identity"]);
});

test("a second tab preserves other grid decisions even before the change event", async (t) => {
  const { area, writes } = origin(t);
  await sharedTab();
  const { reviews: a } = await import("../src/grid-review.ts?first");
  const { reviews: b } = await import("../src/grid-review.ts?second");
  const decision = { key: "8/122" };
  a.record("first", decision);
  b.keep("second", decision);
  assert.deepEqual(JSON.parse(area.getItem(grid)), [
    ["first", "?8/122"],
    ["second", "8/122"],
  ]);
  const before = a.snapshot();
  changed(grid);
  assert.ok(a.snapshot() > before);
  assert.equal(a.kept("second", decision), true);
  b.keep("first", decision);
  a.clear("first");
  assert.equal(a.kept("first", decision), true);
  assert.equal(writes.length, 3);
});

test("drop timing merges independent edits and refreshes without echoing a save", async (t) => {
  const { writes } = origin(t);
  await sharedTab();
  const a = await import("../src/drop-timing.ts?first");
  const b = await import("../src/drop-timing.ts?second");
  const song = (id) => ({ id, marks: { bpm: 120, grid: 0 } });
  const drop = [{ kind: "drop", at: 48000, bass_at: 96000 }];
  const one = song("one");
  const two = song("two");
  a.knownDrops();
  b.knownDrops();
  a.rememberDrops(one, drop);
  b.rememberDrops(two, drop);
  const before = writes.length;
  changed(offsets);
  assert.equal(a.knownDrops().size, 2);
  assert.equal(b.knownDrops().size, 2);
  assert.equal(writes.length, before);
  a.rememberDrops(two, []);
  changed(offsets);
  assert.equal(b.knownDrops().has(b.timingKey(two)), false);
  assert.equal(b.knownDrops().has(b.timingKey(one)), true);
});

test("only the matching tabs hear storage events, including cleanup", async (t) => {
  const { area, writes } = origin(t);
  const original = await tab();
  const picked = await tab();
  const similar = await tab();
  picked.selectWindowStorage("one");
  similar.selectWindowStorage("one-more");
  const event = (key, storageArea = area) =>
    globalThis.window.dispatchEvent(
      Object.assign(new globalThis.Event("storage"), { key, storageArea }),
    );
  const seen = [];
  original.listenStorage((key) => seen.push(["original", key]));
  const stop = picked.listenStorage((key) => seen.push(["picked", key]));
  similar.listenStorage((key) => seen.push(["similar", key]));
  picked.localStorage.setItem(name, "Example");
  event(writes[0]);
  event(name);
  event(name, {});
  assert.deepEqual(seen, [
    ["picked", name],
    ["original", name],
  ]);
  seen.length = 0;
  picked.localStorage.clear();
  event(writes[1]);
  stop();
  event(writes[0]);
  event(null);
  assert.deepEqual(seen, [
    ["picked", name],
    ["original", null],
    ["similar", null],
  ]);
});
