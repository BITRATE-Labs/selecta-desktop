import { roomPresence } from "../src/room-presence.ts";
import assert from "node:assert/strict";
import {
  updateButton,
  restartWarning,
  djName,
  nameLimit,
  readRoom,
  outside,
  claimSlot,
  bubbleCap,
} from "../src/shell-rules.ts";

const update = { build: { app: "0.7.0" } };
const state = (policy, pending, u = update) => ({ policy, pending, update: u });
assert.equal(updateButton(undefined, false), null);
assert.equal(updateButton(state("auto", false, null), false), null);
assert.equal(updateButton(state("off", false), false), null);
const known = updateButton(state("notify", false), false);
assert.equal(known.label, "Update 0.7.0");
assert.equal(known.version, "0.7.0");
assert.equal(known.ready, false);
assert.equal(
  updateButton({ ...state("off", false), progress: 43 }, false).label,
  "Downloading 43%",
);
assert.equal(
  updateButton({ ...state("auto", false), progress: 0 }, false).label,
  "Downloading 0%",
);
assert.equal(
  updateButton({ ...state("auto", false), progress: 100 }, false).label,
  "Checking update…",
);
assert.equal(
  updateButton({ ...state("auto", false), downloaded: true }, false).label,
  "Update ready",
);
const staged = updateButton(state("auto", true), false);
assert.equal(staged.label, "Update ready");
assert.equal(staged.ready, true);
assert.equal(updateButton(state("auto", true), true).label, "Restarting…");

assert.equal(
  restartWarning(true),
  "This will end your session, stop playback and restart Selecta.",
);
assert.equal(
  restartWarning(false, "background"),
  "This will end your session, save your background recording and restart Selecta.",
);
assert.equal(
  restartWarning(true, "manual"),
  "This will end your session, stop playback, save your recording, and restart Selecta.",
);

assert.equal(djName("  DJ   Shadow \n"), "DJ Shadow");
assert.equal(djName("\u0007Bell\u202eevil"), "Bellevil");
assert.equal(djName(" \t "), "");
assert.equal(djName("x".repeat(40)).length, nameLimit);
assert.equal(Array.from(djName("🎧".repeat(40))).length, nameLimit);
assert.equal(
  djName("a".repeat(nameLimit - 1) + " b"),
  "a".repeat(nameLimit - 1),
);

// The feed comes from snapshot differences.
const person = (role, access, name = "") => ({
  role,
  name,
  access,
  live: true,
  connected: true,
});
const room = (role, people, extra = {}) => ({
  role,
  group: { ended: null, people, requests: [], reactions: [], ...extra },
});
const host = person("dj-1", "owner", "Host");
const anon = person("dj-2", "listener");
const named = person("dj-3", "listener", "Ana");
const backlog = [{ id: 4, role: "dj-3", kind: "fire" }];
let r = readRoom(
  outside,
  room("dj-2", [host, anon, named], { reactions: backlog }),
);
assert.equal(r.bubbles.length, 0, "no backlog on join");
assert.equal(r.feed.count, 2);
assert.deepEqual(r.feed.names, ["Ana"], "anonymous listeners are counted only");
assert.equal(r.feed.access, "listener");
const more = [...backlog, { id: 5, role: "dj-3", kind: "wave" }];
r = readRoom(r.feed, room("dj-2", [host, anon, named], { reactions: more }));
assert.deepEqual(r.bubbles, [{ kind: "wave", from: "Ana" }]);
r = readRoom(r.feed, room("dj-2", [host, anon, named], { reactions: more }));
assert.equal(r.bubbles.length, 0, "each reaction once");
const load = { side: 0, id: "song", rev: 2 };
const aimed = room("dj-2", [host, anon, named], {
  reactions: [...more, { id: 6, role: "dj-3", kind: "fire", deck: load }],
});
const playing = { id: "song", rev: 2, playing: true };
assert.deepEqual(readRoom(r.feed, aimed, [playing]).bubbles, [
  { kind: "fire", from: "Ana", deck: load },
]);
for (const other of [
  { ...playing, rev: 3 },
  { ...playing, playing: false },
  { ...playing, id: "next" },
]) {
  const stale = readRoom(r.feed, aimed, [other]);
  assert.equal(stale.bubbles.length, 0);
  assert.equal(
    readRoom(stale.feed, aimed, [playing]).bubbles.length,
    0,
    "a stale reaction never replays",
  );
}
let first = readRoom(outside, room("dj-1", [host]));
first = readRoom(
  first.feed,
  room("dj-1", [host], { reactions: [{ id: 0, role: "dj-1", kind: "fire" }] }),
);
assert.equal(first.bubbles.length, 1, "first reaction in an empty room");

const asking = { ...outside, inRoom: true, ask: "pending" };
r = readRoom(asking, room("dj-3", [host, named]));
assert.equal(r.feed.ask, "pending", "waits for the list");
r = readRoom(r.feed, room("dj-3", [host, named], { requests: ["dj-3"] }));
assert.equal(r.feed.queued, true);
assert.deepEqual(
  readRoom(outside, room("dj-1", [host, named], { requests: ["dj-3"] })).feed
    .incoming,
  [{ role: "dj-3", name: "Ana", person: named }],
);
const mine = readRoom(
  { ...r.feed, ask: "idle", withdrawn: true },
  room("dj-3", [host, named], { requests: ["dj-3"] }),
);
assert.equal(mine.feed.ask, "idle", "the list is behind our own Cancel");
assert.equal(
  readRoom(mine.feed, room("dj-3", [host, named])).feed.ask,
  "idle",
  "taking it back is no answer",
);
for (const [access, leader, may] of [
  ["owner", null, true],
  ["moderator", null, true],
  ["member", null, false],
  ["member", "dj-1", true],
  ["listener", "dj-1", false],
])
  assert.equal(
    readRoom(
      outside,
      room("dj-1", [{ ...host, access }], { timing: { leader } }),
    ).feed.host,
    may,
    access + " " + leader,
  );
const declined = readRoom(r.feed, room("dj-3", [host, named]));
assert.equal(declined.feed.ask, "declined");
const accepted = readRoom(
  r.feed,
  room("dj-3", [host, { ...named, access: "member" }]),
);
assert.equal(accepted.feed.ask, "accepted");
const off = readRoom(
  r.feed,
  room("dj-3", [host, named], {
    settings: { listing: null, listed: "", requests: false, reactions: true },
  }),
);
assert.equal(off.feed.ask, "idle", "requests turned off");
assert.equal(readRoom(r.feed, { role: "solo" }).feed, outside);

const ends = new Array(bubbleCap).fill(0);
for (let i = 0; i < bubbleCap; i++) {
  const slot = claimSlot(ends, 100);
  assert.equal(slot, i);
  ends[slot] = 100 + 2600;
}
assert.equal(claimSlot(ends, 200), -1, "full pool drops");
ends[5] = 150;
assert.equal(claimSlot(ends, 200), 5, "expired node is reused");

const presence = roomPresence();
const roster = (...people) => room(host.role, [host, ...people]);
assert.equal(presence(roster(named), 0), "");
assert.equal(presence(roster(named, anon), 100), "A listener joined");
assert.equal(presence(roster(named, anon), 200), "");
assert.equal(presence(roster(anon), 300), "");
assert.equal(presence(roster(anon, named), 2700), "");
assert.equal(presence(roster(anon, { ...named, access: "member" }), 3100), "");
assert.equal(presence(roster(anon), 3200), "");
assert.equal(presence(roster(anon), 6200), "Ana left");
assert.equal(presence(roster(anon), 6500), "");
assert.equal(presence(undefined, 6700), "");
assert.equal(presence(roster(anon, named), 6800), "");
assert.equal(
  presence(
    roster(
      anon,
      named,
      person("dj-4", "member", "Ben"),
      person("dj-5", "member", "Mel"),
    ),
    6900,
  ),
  "Ben and Mel joined",
);
assert.equal(presence(roster(), 7100), "");
assert.equal(presence(roster(), 10100), "4 people left");
