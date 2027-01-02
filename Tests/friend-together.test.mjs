import assert from "node:assert/strict";
import { test } from "node:test";
import { Together } from "../src/friend-together.ts";

const mine = "1".repeat(48),
  theirs = "2".repeat(48);
const person = (role, contact) => ({
  role,
  name: role,
  live: true,
  connected: true,
  access: "member",
  contact,
});
const room = (people, invite = "first") => ({
  role: "dj-1",
  online: true,
  invite,
  group: { people, settings: { friend_cards: true } },
});
const decks = (...owners) =>
  owners.map((owner) => ({ owner, playing: !!owner }));
const both = [person("dj-1", mine), person("dj-2", theirs)];

test("a back-to-back counts once, after both have played for a minute", () => {
  const together = new Together();
  const at = (seconds, owners, r = room(both)) =>
    together.update(r, decks(...owners), seconds * 1000).map((c) => c.card);
  assert.deepEqual(at(0, ["dj-1"]), []);
  assert.deepEqual(at(70, ["dj-1", "dj-2"]), []);
  assert.deepEqual(at(100, ["dj-2"]), []);
  assert.deepEqual(at(131, ["dj-2"]), [theirs]);
  assert.deepEqual(at(200, ["dj-1", "dj-2"]), []);
  // Another room starts from nothing.
  assert.deepEqual(at(300, ["dj-1", "dj-2"], room(both, "second")), []);
  assert.deepEqual(at(361, ["dj-1", "dj-2"], room(both, "second")), [theirs]);
});

test("a DJ who offers no contact is never reported, in either direction", () => {
  for (const people of [
    [person("dj-1"), person("dj-2", theirs)],
    [person("dj-1", mine), person("dj-2")],
  ]) {
    const together = new Together();
    together.update(room(people), decks("dj-1", "dj-2"), 0);
    assert.deepEqual(
      together.update(room(people), decks("dj-1", "dj-2"), 90_000),
      [],
    );
  }
});
