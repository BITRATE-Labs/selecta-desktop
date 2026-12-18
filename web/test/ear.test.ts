// The built listener wasm (npm run web:build) through the page's wrapper.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { webcrypto } from "node:crypto";
import test from "node:test";
import { Ear, CONTROL, AUDIO } from "../src/ear.ts";

const module = new WebAssembly.Module(
  readFileSync(new URL("../public/listener.wasm", import.meta.url)),
);
const bytes = (s: string) => new TextEncoder().encode(s);
const text = (b: Uint8Array) => new TextDecoder().decode(b);
const ear = () =>
  new Ear(module, webcrypto.getRandomValues(new Uint8Array(32)));

test("a room code becomes a relay room id; a typo is explained", () => {
  const a = ear().open(bytes("0123-4567-89ab-cdef-ghjk"), bytes(""), 48000);
  assert.ok(a.ok);
  assert.match(text(a.text), /^relay:[0-9a-f]{64}$/);
  // Same code, different spelling: same room.
  const b = ear().open(bytes("01234567 89ABCDEF GHJK"), bytes(""), 48000);
  assert.equal(text(b.text), text(a.text));
  const bad = ear().open(bytes("0123-4567"), bytes(""), 48000);
  assert.ok(!bad.ok);
  assert.equal(text(bad.text), "Enter all 20 characters of the room code");
});

test("the first sealed reply has the size the relay expects", () => {
  // Rooms/worker.mjs pairs a guest lane only if its first frame is 72 bytes.
  const e = ear();
  assert.ok(e.open(bytes("0123-4567-89ab-cdef-ghjk"), bytes(""), 48000).ok);
  e.restart(0);
  for (const lane of [CONTROL, AUDIO])
    assert.ok(e.receive(lane, new Uint8Array(32).fill(7), 1).ok);
  const sent = [...e.outgoing()];
  assert.deepEqual(
    sent.map(([lane, d]) => [lane, d.length]),
    [
      [CONTROL, 72],
      [AUDIO, 72],
    ],
  );
  // A forged echo fails authentication and asks the page to reconnect.
  const r = e.receive(CONTROL, new Uint8Array(72), 2);
  assert.ok(!r.ok && !r.ended);
  assert.match(text(r.reason), /rejected|authentication/i);
});

test("silence before joining, at the device rate", () => {
  const e = ear();
  e.open(bytes("0123-4567-89ab-cdef-ghjk"), bytes(""), 44100);
  const pcm = e.render(128);
  assert.equal(pcm.length, 256);
  assert.ok(pcm.every((x) => x === 0));
  assert.equal(JSON.parse(text(e.view())).phase, "connecting");
});
