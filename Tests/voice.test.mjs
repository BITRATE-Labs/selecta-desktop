import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import {
  voiceRoster,
  acceptableSignal,
  retryIn,
  signalFor,
  voiceGone,
  voiceOver,
} from "../src/voice-policy.ts";
const me = {
  role: "dj-1",
  connected: true,
  live: true,
  access: "owner",
  build: { network: { minor: 12 } },
};
const peer = { ...me, role: "dj-2", access: "member" };
const radio = { ...me, role: "dj-3", access: "listener" };
const room = {
  online: true,
  role: me.role,
  reconnects: 0,
  public_id: "local-test",
  group: {
    network: { minor: 12 },
    timing: { generation: 3 },
    people: [me, peer, radio],
  },
};
test("voice requires a live DJ on both ends", () => {
  assert.deepEqual(voiceRoster(room), [peer]);
  for (const patch of [
    { online: false },
    { role: radio.role },
    { group: undefined },
    { role: "dj-77" },
  ])
    assert.equal(voiceRoster({ ...room, ...patch }), undefined);
  for (const patch of [
    { connected: false },
    { live: false },
    { access: "listener" },
    { build: { network: { minor: 11 } } },
  ])
    assert.deepEqual(
      voiceRoster({
        ...room,
        group: { ...room.group, people: [me, { ...peer, ...patch }] },
      }),
      [],
    );
});
test("only the end of the room, or listening to it, ends voice at once", () => {
  const with_ = (patch) => ({ ...room, ...patch });
  for (const patch of [
    {},
    { online: false },
    { reconnects: 1 },
    { public_id: "changed when someone was removed" },
    { group: undefined, online: false },
    { group: { ...room.group, timing: { generation: 4 } } },
  ])
    assert.equal(voiceOver(with_(patch)), false);
  assert.equal(voiceOver(undefined), true);
  assert.equal(voiceOver(with_({ role: "solo" })), true);
  assert.equal(
    voiceOver(with_({ group: { ...room.group, ended: "removed" } })),
    true,
  );
  assert.equal(voiceOver(with_({ role: radio.role })), true);
});
test("a removed person goes at once and a disconnected one may return", () => {
  const people = (list, patch = {}) => ({
    ...room,
    ...patch,
    group: { ...room.group, people: list },
  });
  assert.equal(voiceGone(room, "dj-2"), false);
  assert.equal(voiceGone(people([me]), "dj-2"), true);
  assert.equal(
    voiceGone(people([me, { ...peer, access: "listener" }]), "dj-2"),
    true,
  );
  assert.equal(
    voiceGone(people([me, { ...peer, connected: false }]), "dj-2"),
    false,
  );
  // An old list proves nothing while the room is away.
  assert.equal(voiceGone(people([me], { online: false }), "dj-2"), false);
});
test("a stock 0.7.12 peer is never sent what it does not know", () => {
  const hello = {
    kind: "hello",
    session: "a".repeat(32),
    caps: 2,
    muted: true,
    deaf: false,
    again: true,
  };
  assert.deepEqual(Object.keys(signalFor(0, hello)), [
    "kind",
    "session",
    "caps",
  ]);
  assert.equal(signalFor(2, hello).muted, true);
  // Its own hello has none of it and still counts.
  assert.ok(acceptableSignal({ kind: "hello", session: "a".repeat(32) }, "b"));
});
test("a call is tried again after 2, 5 and 10 seconds, then waits", () => {
  assert.deepEqual([1, 2, 3, 4].map(retryIn), [2, 5, 10, undefined]);
});
test("only addressed audio offers with bounded SDP get through", () => {
  const hello = {
    kind: "hello",
    session: "a".repeat(32),
    target: "b".repeat(32),
  };
  assert.ok(acceptableSignal(hello, hello.target));
  assert.equal(acceptableSignal(hello, "c".repeat(32)), false);
  const message = {
    kind: "offer",
    session: "a".repeat(32),
    target: "b".repeat(32),
    sdp: "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n",
  };
  assert.ok(acceptableSignal(message, message.target));
  for (const patch of [
    { target: "stale" },
    { kind: "media" },
    { sdp: "x".repeat(20000) },
    { sdp: message.sdp + "m=video 9 RTP\r\n" },
    { sdp: message.sdp + "m=application 9 DTLS\r\n" },
  ])
    assert.equal(
      acceptableSignal({ ...message, ...patch }, message.target),
      false,
    );
});

const src = new URL("../src/", import.meta.url);
const read = (name) => readFileSync(new URL(name, src), "utf8");
/** Every module a page loads, by its imports. */
function reach(name, seen = new Set()) {
  if (seen.has(name)) return seen;
  seen.add(name);
  for (const [, from] of read(name).matchAll(
    /(?:from|import)\s*\(?\s*"\.\/([^"?]+)/g,
  ))
    for (const end of ["", ".ts", ".tsx"])
      if (/\.tsx?$/.test(from + end) && existsSync(new URL(from + end, src)))
        reach(from + end, seen);
  return seen;
}
test("the stream picture knows nothing about voice chat", () => {
  const picture = reach("stage.ts");
  assert.ok(picture.size > 5);
  assert.deepEqual(
    [...picture].filter((name) => name.startsWith("voice")),
    [],
  );
  for (const name of readdirSync(src).filter((n) =>
    /^(stage|visual).*\.tsx?$/.test(n),
  ))
    assert.ok(!/from "\.\/voice/.test(read(name)), name);
});
test("a voice has one way out, and it is not the app's sound", () => {
  const voice = readdirSync(src).filter((n) => /^voice.*\.tsx?$/.test(n));
  assert.ok(voice.length > 6);
  const sent = new Set();
  for (const name of voice) {
    const text = read(name);
    // The default output is where the crowd may be listening.
    assert.ok(!/\.destination\b/.test(text), name);
    for (const [, cmd] of text.matchAll(/\bsend(?:<[^>]*>)?\(\s*"(\w+)"/g))
      sent.add(cmd);
  }
  assert.deepEqual([...sent].sort(), ["obs_control", "sharing", "voice_key"]);
});
