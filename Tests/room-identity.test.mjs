import test from "node:test";
import assert from "node:assert/strict";
import {
  displayName,
  djColor,
  followIdentity,
  nickname,
  rememberColor,
} from "../src/room-identity.ts";
import { readRoom, outside } from "../src/shell-rules.ts";

function room() {
  const dj = { live: true, connected: true, access: "member" };
  return {
    role: "dj-1",
    online: true,
    invite: "test",
    group: {
      people: [
        { ...dj, role: "dj-1", name: "First" },
        { ...dj, role: "dj-2", name: "Next" },
      ],
      settings: { dj_colors: true },
      reactions: [],
    },
  };
}

test("local names survive a roster refresh but never replace a name in a snapshot or follow a slot into another room", () => {
  const r = room();
  const before = structuredClone(r);
  const send = () => assert.fail("A nickname must never go on the wire");
  const [me, other] = r.group.people;
  followIdentity(r, send);
  nickname(me, r.group.people, "Unrelated");
  assert.equal(displayName(me, r.group.people), me.name);
  nickname(other, r.group.people, "  On\u202e  Deck ");
  assert.equal(displayName(other, r.group.people), "On Deck");
  assert.deepEqual(r, before);
  assert.equal(displayName(other, before.group.people), "Next");
  const next = structuredClone(r);
  next.group.people.reverse();
  followIdentity(next, send);
  const names = next.group.people;
  assert.equal(displayName(names[0], names), "On Deck");
  const prev = readRoom(outside, next);
  next.group.reactions.push({ id: 1, role: other.role, kind: "fire" });
  const shown = readRoom(prev.feed, next, [], (p) => displayName(p, names));
  assert.equal(shown.bubbles[0].from, "On Deck");
  assert.equal(shown.feed.name, me.name);
  // No nickname leaks into the room read by another surface.
  assert.equal(readRoom(prev.feed, next).bubbles[0].from, "Next");
  const different = room();
  different.invite = "other";
  followIdentity(different, send);
  assert.equal(displayName(other, different.group.people), "Next");
  nickname(other, different.group.people, "Temporary");
  followIdentity(undefined, send);
  followIdentity(different, send);
  assert.equal(displayName(other, different.group.people), "Next");
  followIdentity(undefined, send);
});

test("a saved color is offered once, only after a compatible room admits the DJ", () => {
  const old = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const values = new Map();
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (k) => values.get(k) ?? null,
      setItem: (k, v) => values.set(k, v),
      removeItem: (k) => values.delete(k),
    },
  });
  try {
    const r = room();
    const sent = [];
    const tick = () => followIdentity(r, (v) => sent.push(v));
    rememberColor("#0102ff");
    delete r.group.settings.dj_colors;
    tick();
    r.group.settings.dj_colors = true;
    r.group.people[0].access = "listener";
    tick();
    r.group.people[0].access = "member";
    r.online = false;
    tick();
    assert.deepEqual(sent, []);
    r.online = true;
    tick();
    tick();
    assert.deepEqual(sent, ["#0102ff"]);
    assert.equal(
      djColor({ ...r.group.people[0], color: [1, 2, 255] }),
      "#0102ff",
    );
    followIdentity(undefined, () => {});
    rememberColor(null);
    tick();
    assert.equal(sent.length, 1);
    assert.equal(values.size, 0);
  } finally {
    followIdentity(undefined, () => {});
    if (old) Object.defineProperty(globalThis, "localStorage", old);
    else delete globalThis.localStorage;
  }
});
