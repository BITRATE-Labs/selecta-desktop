import { test } from "node:test";
import assert from "node:assert/strict";
import {
  orderedChannels,
  roomDeckRequest,
  roomDeckSync,
  otherDecks,
} from "../src/room-decks.ts";

const all = Array.from({ length: 8 }, (_, i) => i);
function desk(preferred = [0, 1, 2, 3]) {
  const split_decks = { "dj-1": [0, 1] };
  const person = {
    role: "dj-2",
    access: "member",
    connected: true,
    live: true,
  };
  return {
    room: {
      role: person.role,
      online: true,
      group: { settings: { split_decks }, people: [person] },
    },
    midi_channels: { preferred, custom: false },
    view: {
      board: {
        decks: all.map((i) => ({ owner: i <= 1 ? "dj-1" : null, length: 0 })),
      },
    },
  };
}
test("controller channels, keyboard fallback, pending joins, review and listeners", () => {
  const s = desk([4, 7, 0, 3]);
  assert.deepEqual(roomDeckRequest(s), {
    cmd: "manage",
    change: { action: "request_decks", preferred: [4, 7, 0, 3] },
  });
  delete s.midi_channels;
  assert.deepEqual(roomDeckRequest(s).change.preferred, [0, 1]);
  assert.equal(roomDeckRequest({ ...s, review: true }), undefined);
  s.room.online = false;
  assert.equal(roomDeckRequest(s), undefined);
  s.room.online = true;
  s.room.group.people[0].access = "listener";
  assert.equal(roomDeckRequest(s), undefined);
});

test("screen positions and controller routes are independent outside a room", () => {
  const s = desk([4, 7, 0, 3]);
  delete s.room;
  s.midi_channels.custom = true;
  assert.deepEqual(orderedChannels(s, all), all);
  assert.deepEqual(
    orderedChannels(s, all, "controller"),
    [4, 7, 0, 3, 1, 2, 5, 6],
  );
  assert.deepEqual(
    orderedChannels(s, all, "custom", "84351267"),
    [7, 3, 2, 4, 0, 1, 5, 6],
  );
  assert.deepEqual(
    orderedChannels(s, all.slice(0, 4), "custom", "84351267"),
    [3, 2, 0, 1],
  );
  assert.deepEqual(orderedChannels(s, all, "custom", "88888888"), all);
  assert.deepEqual(s.midi_channels.preferred, [4, 7, 0, 3]);
  assert.deepEqual(
    orderedChannels({ ...s, review: {} }, all, "controller"),
    all,
  );
});

test("factory mappings follow the whole allocation, retain it through drops, and reset on leave", () => {
  const s = desk(),
    slots = [2, 3, 4, 5];
  s.room.group.settings.split_decks["dj-2"] = slots;
  assert.deepEqual(roomDeckRequest(s), {
    cmd: "midi_decks",
    action: "room",
    slots,
  });
  s.midi_channels.room = slots;
  assert.equal(roomDeckRequest(s), undefined);
  assert.deepEqual(orderedChannels(s, all), all);
  assert.deepEqual(
    orderedChannels(s, all, "controller"),
    [2, 3, 4, 5, 0, 1, 6, 7],
  );
  s.room.online = false;
  assert.equal(roomDeckRequest(s), undefined);
  delete s.room;
  assert.deepEqual(roomDeckRequest(s), {
    cmd: "midi_decks",
    action: "room",
    slots: null,
  });
});

test("a saved mapping stays in charge across overlapping assignments and loads", () => {
  const s = desk([4, 7, 0, 3]);
  s.midi_channels.custom = true;
  s.room.group.settings.split_decks["dj-2"] = [4, 7, 2, 3];
  assert.equal(roomDeckRequest(s), undefined);
  assert.deepEqual(orderedChannels(s, all), all);
  assert.deepEqual(
    orderedChannels(s, all, "controller"),
    [4, 7, 0, 3, 1, 2, 5, 6],
  );
  assert.equal(otherDecks(s) & 1, 0);
  assert.ok(otherDecks(s) & 2);
  s.view.board.decks[1].owner = s.room.role;
  assert.ok(otherDecks(s) & 2);
  assert.equal(otherDecks({ ...s, review: true }), 0);
});

test("a partially filled room waits until another eligible channel is available", async () => {
  const s = desk();
  Object.assign(s.room.group.settings.split_decks, {
    "dj-1": [0, 1, 2, 3],
    "dj-2": [4, 5],
  });
  s.view.board.decks[6].length = 30;
  s.view.board.decks[7].offered = true;
  assert.equal(roomDeckRequest(s), undefined);
  s.view.board.decks[7].offered = false;
  const sent = [];
  const tick = roomDeckSync(
    async (cmd, args) => sent.push({ cmd, ...args }),
    assert.fail,
  );
  tick(s, 0);
  tick(s, 10);
  await new Promise((resolve) => setImmediate(resolve));
  tick(s, 50);
  assert.deepEqual(sent, [roomDeckRequest(s)]);
  tick(s, 5000);
  assert.equal(sent.length, 2);
});
