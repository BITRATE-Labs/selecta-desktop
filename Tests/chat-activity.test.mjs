import test from "node:test";
import assert from "node:assert/strict";
import { activityLimit, readActivity } from "../src/chat-activity.ts";
import { followIdentity, nickname } from "../src/room-identity.ts";
import { outside, readRoom } from "../src/shell-rules.ts";

const blank = "0".repeat(64);
const person = (n, name, access = "member") => ({
  role: "dj-" + n,
  name,
  access,
  live: true,
  connected: true,
});

// A room of its own per test. `at` is the desk's time in milliseconds.
function room() {
  const visits = [];
  const r = {
    role: "dj-1",
    online: true,
    invite: "test",
    group: {
      ended: null,
      people: [],
      visits,
      chat: [],
      decks: [null, null],
    },
  };
  const decks = [0, 1].map(() => ({
    id: blank,
    rev: 1,
    length: 0,
    owner: null,
  }));
  const g = r.group;
  let log;
  let at = 1000;
  const self = {
    r,
    g,
    decks,
    wait: (ms) => void (at += ms),
    visit: (kind, name, listener = false) =>
      visits.push({ kind, name, listener, at_ms: ++at }),
    join(n, name, access) {
      g.people = [...g.people, person(n, name, access)];
      self.visit(visits.length ? "joined" : "created", name);
    },
    leave(n) {
      const gone = g.people.find((p) => p.role === "dj-" + n);
      g.people = g.people.filter((p) => p !== gone);
      self.visit("left", gone.name);
    },
    load(side, n, title, more) {
      const id = String(++at).padStart(64, "a");
      g.decks[side] = { id, title, ...more };
      Object.assign(decks[side], { id, length: 9, owner: "dj-" + n });
      decks[side].rev++;
    },
    // Every snapshot is a new object from the desk.
    read() {
      const copy = structuredClone({ r, decks });
      log = readActivity(log, copy.r, copy.decks, at);
      return self.lines();
    },
    lines: () =>
      (log?.lines ?? []).map((l) =>
        [
          l.name,
          l.text,
          l.track && l.track + " on",
          l.deck !== undefined && "deck " + (l.deck + 1),
        ]
          .filter(Boolean)
          .join(" "),
      ),
    log: () => log,
  };
  self.join(1, "Ana", "owner");
  return self;
}

test("a late arrival reads the room's own history and nothing about the decks", () => {
  const x = room();
  x.visit("joined", "Cy");
  x.visit("left", "Cy");
  x.load(0, 1, "Night Drive");
  assert.deepEqual(x.read(), ["Ana created the room", "Cy joined", "Cy left"]);
  assert.deepEqual(x.read().length, 3);
});

test("joins, leaves, loads and handoffs each leave one line", () => {
  const x = room();
  x.read();
  x.join(2, "Bo");
  x.read();
  x.load(0, 2, "Night Drive");
  x.read();
  // Playing and mixing say nothing.
  Object.assign(x.decks[0], { playing: true, fader: 0.4, pos: 48000 });
  x.read();
  x.decks[0].owner = "dj-1";
  x.read();
  x.wait(60_000);
  Object.assign(x.decks[0], { id: blank, length: 0, owner: null });
  x.decks[0].rev++;
  x.g.decks[0] = null;
  x.read();
  // Joining claims empty decks.
  x.decks[1].owner = "dj-2";
  x.leave(2);
  assert.deepEqual(x.read().slice(1), [
    "Bo joined",
    "Bo loaded Night Drive on deck 1",
    "Ana took deck 1",
    "Ana ejected deck 1",
    "Bo left",
  ]);
});

test("listeners stay out until they become a DJ", () => {
  const x = room();
  x.read();
  x.g.people = [...x.g.people, person(2, "Bo", "listener")];
  x.visit("joined", "Bo", true);
  x.visit("joined", "", true);
  x.visit("left", "", true);
  assert.deepEqual(x.read(), ["Ana created the room"]);
  x.g.people[1].access = "member";
  x.read();
  x.g.people[1].access = "owner";
  assert.deepEqual(x.read().slice(1), [
    "Bo became a DJ",
    "Bo became the owner",
  ]);
  x.g.people[0].access = "listener";
  assert.deepEqual(x.read(), [], "A listener has no chat");
});

test("two DJs with one name are never taken for each other", () => {
  const x = room();
  x.join(2, "Bo");
  x.leave(2);
  x.join(3, "Bo");
  x.join(4, "Cy");
  x.read();
  const roles = () => x.log().lines.map((l) => l.name + " " + l.role);
  assert.deepEqual(roles(), [
    "Ana dj-1",
    "Bo undefined",
    "Bo undefined",
    "Bo undefined",
    "Cy dj-4",
  ]);
  x.join(5, "Bo");
  x.read();
  x.leave(3);
  x.read();
  assert.deepEqual(roles().slice(5), ["Bo dj-5", "Bo dj-3"]);
  assert.deepEqual(
    x.log().gone.map((p) => p.role),
    ["dj-3"],
    "A DJ who left can still be named and added",
  );
});

test("a hidden title is never named", () => {
  const x = room();
  x.read();
  x.load(0, 1, "Secret Demo", { masked: true });
  x.load(1, 1, " ");
  assert.deepEqual(x.read().slice(1), [
    "Ana loaded a track on deck 1",
    "Ana loaded a track on deck 2",
  ]);
  assert.ok(!JSON.stringify(x.log().lines).includes("Secret"));
});

test("a title that arrives late is waited for", () => {
  const x = room();
  x.read();
  x.load(0, 1, "Night Drive");
  const card = x.g.decks[0];
  x.g.decks[0] = null;
  assert.equal(x.read().length, 1);
  x.g.decks[0] = card;
  assert.equal(x.read().at(-1), "Ana loaded Night Drive on deck 1");
  assert.equal(x.read().length, 2);
});

test("trying tracks on a deck keeps the last one, unless someone wrote or time passed", () => {
  const x = room();
  x.read();
  x.load(0, 1, "One");
  x.read();
  x.load(1, 1, "Other deck");
  x.read();
  x.load(0, 1, "Two");
  assert.deepEqual(x.read().slice(1), [
    "Ana loaded Other deck on deck 2",
    "Ana loaded Two on deck 1",
  ]);
  x.g.chat.push({ id: 1, role: "dj-1", text: "Hi" });
  x.load(0, 1, "Three");
  x.read();
  x.wait(31_000);
  x.load(0, 1, "Four");
  assert.deepEqual(x.read().slice(2), [
    "Ana loaded Two on deck 1",
    "Ana loaded Three on deck 1",
    "Ana loaded Four on deck 1",
  ]);
  assert.deepEqual(
    x.log().lines.map((l) => l.after),
    [0, 0, 0, 1, 1],
  );
});

test("a reconnect repeats nothing and catches up on what it missed", () => {
  const x = room();
  x.join(2, "Bo");
  x.read();
  x.load(0, 1, "Night Drive");
  const before = x.read();
  const older = structuredClone(x.decks);
  x.r.online = false;
  x.g.people[0].connected = false;
  assert.deepEqual(x.read(), before);
  x.r.online = true;
  x.g.people[0].connected = true;
  older[0].rev--;
  x.decks.splice(0, 2, ...older);
  x.read();
  x.decks[0].rev++;
  assert.deepEqual(x.read(), before);
  x.g.visits.splice(1, 1); // The room drops its oldest visit after the creation.
  x.leave(2);
  assert.deepEqual(x.read(), [...before, "Bo left"]);
  x.r.group.ended = "expired";
  assert.deepEqual(x.read(), []);
});

test("the list is bounded and survives chat being cleared", () => {
  const x = room();
  x.g.chat.push({ id: 7, role: "dj-1", text: "Hi" });
  x.read();
  for (let i = 0; i < activityLimit + 20; i++) {
    x.wait(31_000);
    x.load(0, 1, "Track " + i);
    x.read();
  }
  assert.equal(x.lines().length, activityLimit);
  assert.equal(x.lines().at(-1), "Ana loaded Track 119 on deck 1");
  assert.equal(x.log().lines.at(-1).after, 7);
  x.g.chat = [];
  x.read();
  assert.ok(x.log().lines.every((l) => l.after === 0));
});

test("a nickname stays on this desk and activity adds nothing to the room feed", () => {
  const x = room();
  x.join(2, "Bo");
  followIdentity(x.r, () => assert.fail("Nothing to send"));
  nickname(x.g.people[1], x.g.people, "Partner");
  const before = JSON.stringify(x.r);
  const log = readActivity(undefined, x.r, x.decks, 0);
  assert.equal(log.lines.at(-1).name, "Partner");
  assert.equal(JSON.stringify(x.r), before);
  // Unread, popups and sounds follow chat messages alone.
  assert.equal(x.g.chat.length, 0);
  assert.deepEqual(readRoom(outside, x.r).bubbles, []);
});
