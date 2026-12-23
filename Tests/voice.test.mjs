import { test } from "node:test";
import assert from "node:assert/strict";
import {
  voiceRoster,
  acceptableSignal,
  voiceContext,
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
test("room changes, reconnects and clock handoffs invalidate the voice context", () => {
  for (const patch of [
    { reconnects: 1 },
    { public_id: "new" },
    { group: { ...room.group, timing: { generation: 4 } } },
  ])
    assert.notEqual(voiceContext(room), voiceContext({ ...room, ...patch }));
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
