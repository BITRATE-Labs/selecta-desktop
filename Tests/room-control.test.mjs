import test from "node:test";
import assert from "node:assert/strict";
import {
  sharedControl,
  mayCloseRoom,
  mayEditMixer,
  roomInterruption,
} from "../src/room-control.ts";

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
      settings: { close_room: true },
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
  room.group.settings = {};
  assert.equal(mayCloseRoom(room), false);
  room.group.settings.close_room = true;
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
