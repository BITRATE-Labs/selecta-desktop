import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as tick } from "node:timers/promises";
import { RoomContacts } from "../src/room-contact.ts";

function setup() {
  const wire = [],
    cloud = [];
  const person = {
    role: "dj-1",
    access: "owner",
    live: true,
    connected: true,
    name: "Local",
  };
  const settings = {
    listing: null,
    listed: "Listener code off",
    friend_cards: true,
  };
  const room = {
    online: true,
    invite: "private",
    role: person.role,
    public_id: "1".repeat(64),
    group: { settings, people: [person] },
  };
  let clock = 1000;
  const contacts = new RoomContacts(
    async (x) => {
      wire.push(x);
      return true;
    },
    () => clock,
  );
  const request = async (op, args) => {
    assert.equal(op, "update");
    cloud.push(args);
  };
  function frame(after = 0) {
    clock += after;
    contacts.follow(room, 5);
  }
  return { room, person, settings, contacts, request, wire, cloud, frame };
}

test("Guest, listener, offline, obsolete and read-only sessions advertise nothing", () => {
  const { room, person, settings, contacts, request, wire, cloud, frame } =
    setup();
  frame();
  contacts.connect(request);
  frame();
  contacts.connect(request, true);
  person.access = "listener";
  frame();
  person.access = "member";
  person.connected = false;
  frame();
  person.connected = true;
  room.online = false;
  frame();
  room.online = true;
  settings.friend_cards = false;
  frame();
  assert.deepEqual(wire, []);
  assert.deepEqual(cloud, []);
});

test("Only an explicitly shared private room with a working code reaches friends", async () => {
  const { settings, contacts, request, wire, cloud, frame } = setup();
  contacts.connect(request, true);
  frame();
  await tick();
  const { card } = cloud[0];
  assert.match(card, /^[a-f0-9]{48}$/);
  assert.deepEqual(cloud, [{ card, listing: null }]);
  assert.deepEqual(wire, [{ action: "contact", card }]);
  for (let n = 0; n < 1200; n++) frame(10);
  assert.equal(cloud.length, 1);
  await contacts.discover("Stage");
  assert.deepEqual(wire.at(-1), { action: "listener_code", name: "Stage" });
  settings.listed = "Starting listener code";
  frame();
  await tick();
  assert.equal(cloud.at(-1).listing, null);
  settings.listed = "Listener code active";
  frame();
  await tick();
  const code = cloud.at(-1).listing.code;
  assert.match(code, /^[0-9A-Z]{6}$/);
  assert.deepEqual(cloud.at(-1), {
    card,
    listing: { code, title: "Stage", listeners: 5, djs: 1 },
  });
  assert(contacts.get().shown);
  const count = cloud.length;
  frame(29999);
  assert.equal(cloud.length, count);
  frame(1);
  await tick();
  assert.equal(cloud.length, count + 1);
  settings.listing = "Public";
  settings.listed = "Listed";
  frame();
  await tick();
  assert.equal(cloud.at(-1).listing, null);
  assert(!contacts.get().title);
  settings.listing = null;
  settings.listed = "Listener code active";
  frame(31000);
  await tick();
  assert.equal(cloud.at(-1).listing, null);
  contacts.connect();
  assert.deepEqual(wire.at(-1), { action: "contact", card: null });
  assert.deepEqual(cloud.at(-1), { card, close: true });
});

test("Opting out invalidates a previously visible handle while preserving discovery", async () => {
  const { settings, contacts, request, wire, cloud, frame } = setup();
  contacts.connect(request, true);
  settings.listed = "Listener code active";
  await contacts.discover("Stage", true);
  frame();
  await tick();
  const { card } = cloud[0];
  contacts.allow(false);
  assert.deepEqual(cloud.at(-1), { card, close: true });
  frame();
  await tick();
  assert.notEqual(cloud.at(-1).card, card);
  assert.equal(cloud.at(-1).listing.title, "Stage");
  assert.deepEqual(wire.at(-1), { action: "contact", card: null });
  await contacts.discover();
  frame();
  await tick();
  assert.equal(cloud.at(-1).close, true);
});

test("A sign-out racing the account service cannot re-advertise an old card", async () => {
  const { contacts, request, wire, cloud, frame } = setup();
  const { promise, resolve } = Promise.withResolvers();
  contacts.connect(async (...args) => {
    await request(...args);
    return promise;
  }, true);
  frame();
  contacts.connect();
  resolve();
  await tick();
  assert.deepEqual(wire, []);
  assert.deepEqual(cloud.at(-1), { card: cloud[0].card, close: true });
});

test("An account outage never publishes an unusable card or polls every frame", async () => {
  const { contacts, wire, frame } = setup();
  let tries = 0;
  contacts.connect(async () => {
    if (!tries++) throw Error("Unavailable");
  }, true);
  frame();
  await tick();
  frame(29000);
  assert.equal(tries, 1);
  assert(contacts.get().failed);
  assert.deepEqual(wire, []);
  frame(1000);
  await tick();
  assert.equal(wire.length, 1);
  assert(!contacts.get().failed);
});
