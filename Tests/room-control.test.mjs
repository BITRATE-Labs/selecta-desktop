import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import {
  sharedControl,
  mayCloseRoom,
  mayEditMixer,
  roomInterruption,
  withDjs,
  withPeople,
} from "../src/room-control.ts";

test("a room with nobody else in it is no company", () => {
  const me = { role: "dj-1", access: "owner" };
  const here = (...people) => {
    const room = { role: me.role, group: { people } };
    return [withDjs(room), withPeople(room)];
  };
  assert.deepEqual(here(me), [false, false]);
  assert.deepEqual(here(me, { role: "dj-2", access: "listener" }), [
    false,
    true,
  ]);
  assert.deepEqual(here(me, { role: "dj-2", access: "member" }), [true, true]);
  assert.equal(withPeople({ role: "dj-1", group: { people: [] } }), true);
  assert.equal(withPeople({ role: "dj-1" }), true);
  assert.equal(withPeople({ role: "solo" }), false);
  assert.equal(withPeople(), false);
});

test("closing the room requires a compatible clock and a live owner or current DJ leader", () => {
  const person = {
    role: "dj-2",
    access: "member",
    live: true,
    connected: true,
  };
  const room = {
    online: true,
    role: person.role,
    group: {
      people: [person],
      timing: { leader: "dj-1" },
    },
  };
  assert.equal(mayCloseRoom(room), false);
  room.group.timing.leader = person.role;
  assert.equal(mayCloseRoom(room), true);
  person.access = "listener";
  assert.equal(mayCloseRoom(room), false);
  person.access = "owner";
  room.group.timing.leader = null;
  assert.equal(mayCloseRoom(room), true);
  room.group.timing.proposal = { id: 1 };
  assert.equal(mayCloseRoom(room), false);
  room.group.timing.proposal = null;
  room.online = false;
  assert.equal(mayCloseRoom(room), false);
});
import { roomDefaults, rememberRoom } from "../src/room-preferences.ts";

test("a frozen room is distinct from playback, a finished room and solo work", () => {
  const room = { online: false, group: { ended: null } };
  assert.equal(roomInterruption(room), "Reconnecting");
  room.online = true;
  assert.equal(roomInterruption(room), undefined);
  room.online = false;
  room.group.ended = "removed";
  assert.equal(roomInterruption(room), "Disconnected");
  assert.equal(roomInterruption({ online: false }), undefined);
  assert.equal(roomInterruption(undefined), undefined);
});

test("open control starts on and remembers the owner's choice", () => {
  const store = new Map();
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (key) => store.get(key),
      setItem: (k, v) => store.set(k, v),
    },
  });
  try {
    assert.equal(roomDefaults().openControl, true);
    rememberRoom({ openControl: false });
    rememberRoom({ name: "Booth" });
    assert.equal(roomDefaults().openControl, false);
    rememberRoom({ openControl: true });
    assert.equal(roomDefaults().openControl, true);
  } finally {
    delete globalThis.localStorage;
  }
});

test("only connected, live DJs share control and mixer edits without a deck", () => {
  const person = {
    role: "dj-2",
    access: "member",
    live: true,
    connected: true,
  };
  const room = {
    role: person.role,
    group: {
      people: [person],
      settings: { open_control: true },
      timing: { leader: "dj-1" },
    },
  };
  const snapshot = { room, view: { board: { decks: [{ owner: "dj-1" }] } } };
  for (const access of [
    "owner",
    "moderator",
    "member",
    "listener",
    undefined,
  ]) {
    person.access = access;
    assert.equal(sharedControl(room), !!access && access !== "listener");
    assert.equal(mayEditMixer(snapshot), !!access && access !== "listener");
  }
  person.access = "member";
  person.connected = false;
  assert.equal(sharedControl(room), false);
  person.connected = true;
  person.live = false;
  assert.equal(sharedControl(room), false);
  person.live = true;
  room.group.settings.open_control = false;
  assert.equal(mayEditMixer(snapshot), false);
  room.group.settings.deck_grants = ["someone-else"];
  assert.equal(sharedControl(room), false);
  room.group.settings.deck_grants = [person.role];
  assert.equal(sharedControl(room), true);
  assert.equal(mayEditMixer(snapshot), true);
  person.access = "listener";
  assert.equal(sharedControl(room), false);
  person.access = "member";
  room.group.settings.deck_grants = [];
  snapshot.view.board.decks[0].owner = person.role;
  assert.equal(mayEditMixer(snapshot), true);
  person.access = "listener";
  assert.equal(mayEditMixer(snapshot), false);
  assert.equal(mayEditMixer({ view: snapshot.view }), true);
});

test("a notice that names a person is shown but never logged", async () => {
  const shown = [],
    logged = [];
  globalThis.window = {
    addEventListener() {},
    dispatchEvent: (e) => shown.push(e.detail),
    __TAURI_INTERNALS__: {
      invoke: async (_, args) => void logged.push(JSON.stringify(args)),
    },
  };
  const { outputFiles } = await build({
    entryPoints: ["src/api.ts"],
    bundle: true,
    write: false,
    format: "esm",
  });
  const { roomNotice } = await import(
    "data:text/javascript;base64," +
      Buffer.from(outputFiles[0].contents).toString("base64")
  );
  const slow = "The connection between you and Bea can’t keep up.";
  roomNotice({ notice: 4, named: 4, message: slow });
  roomNotice({ notice: 5, named: 4, message: "Deck 1 paused" });
  assert.deepEqual(shown, [slow, "Deck 1 paused"]);
  assert.equal(logged.length, 1);
  assert.match(logged[0], /notice: Deck 1 paused/);
});
