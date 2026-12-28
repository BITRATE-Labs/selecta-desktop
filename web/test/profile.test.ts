import { test } from "node:test";
import assert from "node:assert/strict";
import type { Snapshot } from "../../src/desk-snapshot.ts";
import {
  directory,
  profileChoice,
  selectProfile,
  checkDesk,
} from "../src/profile-choice.ts";
import {
  openShelf,
  saveShelf,
  duplicateShelf,
} from "../src/profile-catalog.ts";
import { copySettings } from "../src/profile-copy.ts";
import { SaveBarrier } from "../src/saved.ts";

const encode = (v: unknown) => new TextEncoder().encode(JSON.stringify(v));
const read = (v?: Uint8Array) => JSON.parse(new TextDecoder().decode(v));
const create = (name: string) => profileChoice({ action: "create", name });
const duplicate = (storage: Record<string, string> = {}) =>
  profileChoice({ action: "duplicate", name: "Copy", storage });

test("a running tab stays pinned as new tabs choose the last selected profile", () => {
  const original = directory();
  const selected = selectProfile(original, create("  Mixer  "), "second");
  assert.deepEqual(original, {
    current: "default",
    items: [{ id: "default", name: "Default" }],
  });
  assert.equal(directory(selected).current, "second");
  assert.equal(directory(selected, "default").current, "default");
  assert.equal(selected.items[1].name, "Mixer");
  assert.throws(() => directory(selected, "missing"));
  assert.throws(
    () => selectProfile(selected, create("mIxEr"), "third"),
    /in use/,
  );
  assert.throws(() =>
    selectProfile(selected, { action: "switch", id: "missing" }, "missing"),
  );
  assert.throws(() => selectProfile(original, create("DEFAULT"), "third"));
});

test("invalid names and over-capacity concurrent creates are rejected at commit", () => {
  for (const name of [
    "",
    " ",
    ".",
    "..",
    "x/y",
    "x\\y",
    "name?",
    "a\nb",
    "\tword",
    "😀".repeat(49),
  ])
    assert.throws(() => create(name));
  assert.doesNotThrow(() => create("😀".repeat(48)));
  let list = directory();
  for (let i = 1; i < 32; i++)
    list = selectProfile(list, create("Desk " + i), "d" + i);
  assert.throws(
    () => selectProfile(list, create("Overflow"), "overflow"),
    /32/,
  );
  assert.equal(
    selectProfile(list, { action: "switch", id: "default" }, "default").items
      .length,
    32,
  );
});

test("duplicate takes only eligible settings and explicit playlist copies", () => {
  assert.deepEqual(duplicate(), {
    action: "duplicate",
    name: "Copy",
    storage: {},
    playlists: false,
  });
  for (const key of [
    "selecta-playlist-pins",
    "selecta-track-tags-v1",
    "account",
    "stream.key",
  ])
    assert.throws(() => duplicate({ [key]: "[]" }));
  assert.throws(() =>
    profileChoice({
      action: "duplicate",
      name: "Copy",
      storage: {},
      playlists: 1,
    }),
  );
  assert.doesNotThrow(() =>
    profileChoice({
      action: "duplicate",
      name: "Copy",
      storage: { "selecta-playlist-pins": "[]" },
      playlists: true,
    }),
  );
});

test("settings history follows the copy without consent, activation or listening history", () => {
  const settings = read(
    copySettings(
      encode({
        sync: true,
        output: { multiband: true, upward: true, lift_max: 1 },
        "display.theme": "light",
        "pickup.mode": "catch",
        last: [{ lock: true, history: "previous" }],
        "room.startup": {},
        "obs.reconnect": true,
        "usage.named": true,
        "account.selecta": {},
        "stream.token": "private",
        history: ["previous"],
        about: {
          shown: "0.8.2",
          done: ["update", "master-dynamics-v1"],
          by: { sync: "app", "account.selecta": "app" },
          told: [
            { id: "update", old: { sync: false, "stream.token": "private" } },
          ],
        },
      }),
    ),
  );
  assert.deepEqual(settings, {
    sync: true,
    output: { multiband: true, upward: true, lift_max: 1 },
    "display.theme": "light",
    "pickup.mode": "catch",
    last: [{ lock: true }],
    about: {
      shown: "0.8.2",
      done: ["update", "master-dynamics-v1"],
      by: { sync: "app" },
      seen: {},
      touched: [],
      told: [{ id: "update", old: { sync: false } }],
    },
  });
  assert.throws(() => copySettings(undefined));
  assert.throws(() => copySettings(encode({})));
});

const track = { id: "local", marks: { grid: 120 } };
const base = {
  entries: [track],
  local: { local: { cues: [1] } },
  notes: { local: { track: "note" } },
  copies: { local: ["second"] },
  private: ["local"],
  playlists: [
    {
      key: "one",
      name: "Mine",
      folder: [],
      ids: ["local", "remote", "local"],
      rows: ["first", "foreign", "second"],
    },
  ],
  playlist_references: { remote: { name: "From another visit" } },
  samples: ["armed"],
  jumps: [4, 8],
  previews_off: true,
};

test("fresh shares tracks, cues and privacy only; a copied list has independent local rows", () => {
  const original = encode(base);
  const fresh = read(openShelf(original, undefined, true));
  assert.deepEqual(fresh, {
    entries: base.entries,
    local: base.local,
    notes: base.notes,
    copies: base.copies,
    private: base.private,
  });
  assert.equal(openShelf(original, undefined, false), original);
  const noLists = read(duplicateShelf(original, original, false));
  assert.deepEqual(noLists, { jumps: [4, 8], previews_off: true });
  const withLists = read(duplicateShelf(original, original, true));
  assert.deepEqual(withLists, {
    ...noLists,
    playlists: [
      {
        key: "one",
        name: "Mine",
        folder: [],
        ids: ["local", "local"],
        rows: ["first", "second"],
      },
    ],
  });
});

test("A to B to A reload sees shared grid and cue edits without changing A's playlist", () => {
  const a = encode(base);
  const b = openShelf(a, undefined, true);
  const update = {
    ...read(b),
    entries: [{ id: "local", marks: { grid: 480 } }],
    local: { local: { cues: [2] } },
    playlists: [],
  };
  const result = saveShelf(a, undefined, b, encode(update), true, false);
  const revisited = read(openShelf(result.shared, undefined, false));
  assert.deepEqual(revisited.entries, update.entries);
  assert.deepEqual(revisited.local, update.local);
  assert.deepEqual(revisited.playlists, base.playlists);
  assert.deepEqual(read(result.own), { playlists: [] });
  assert.deepEqual(read(openShelf(result.shared, result.own, true)), update);
});

test("a stale tab cannot undo another profile's edits or make a track public", () => {
  const original = encode({ ...base, private: [] });
  const later = encode({
    ...base,
    entries: [track, { id: "next" }],
    local: { local: { cues: [9] } },
  });
  const before = openShelf(original, undefined, true);
  const next = encode({ ...read(before), playlists: [] });
  const merged = saveShelf(later, undefined, before, next, true, true);
  const result = read(merged.shared);
  assert.deepEqual(result.private, ["local"]);
  assert.deepEqual(result.local, { local: { cues: [9] } });
  assert.equal(result.entries.length, 2);
  assert.deepEqual(result.playlists, base.playlists);
});

test("concurrent grid and cue edits on a previously unedited song both survive", () => {
  const before = encode({ entries: [track] });
  const first = encode({
    entries: [{ ...track, marks: { grid: 480 } }],
    local: { local: { manual: true, pinned: ["grid"], cues: [], hidden: [] } },
    copies: { local: ["first"] },
  });
  const second = encode({
    entries: [{ ...track, title: "New title" }],
    local: { local: { manual: false, pinned: [], cues: [7], hidden: [] } },
    copies: { local: ["second"] },
  });
  for (const [head, update] of [
    [first, second],
    [second, first],
  ]) {
    const result = read(
      saveShelf(head, undefined, before, update, true, true).shared,
    );
    assert.deepEqual(result.entries, [
      { id: "local", marks: { grid: 480 }, title: "New title" },
    ]);
    assert.deepEqual(result.local.local, {
      manual: true,
      pinned: ["grid"],
      cues: [7],
      hidden: [],
    });
    assert.deepEqual(result.copies.local.sort(), ["first", "second"]);
  }
});

test("a failed save blocks switching until that record is saved again", async () => {
  const saves = new SaveBarrier();
  let finish!: () => void;
  saves.track(
    3,
    new Promise<void>((resolve) => {
      finish = resolve;
    }),
  );
  let ready = false;
  const waiting = saves.wait().then(() => {
    ready = true;
  });
  await Promise.resolve();
  assert.equal(ready, false);
  finish();
  await waiting;
  assert.equal(ready, true);
  saves.track(1, Promise.reject(Error("out of space")));
  saves.track(3, Promise.resolve());
  await assert.rejects(saves.wait(), /storage/);
  saves.track(1, Promise.resolve());
  await saves.wait();
});

test("active room, audio, review and import operations keep the current profile", () => {
  const available = {
    room: { role: "solo" },
    view: { board: { decks: [{}] } },
    importing: { active: false },
  };
  checkDesk(available as Snapshot);
  for (const data of [
    { room: { role: "friend" } },
    { room: { role: "solo", group: {} } },
    { view: { board: { decks: [{ playing: true }] } } },
    { review: {} },
    { record: [] },
    { importing: { active: true } },
    { cue_preview: 0 },
    { audition: 0 },
  ])
    assert.throws(() => checkDesk({ ...available, ...data } as Snapshot));
});
