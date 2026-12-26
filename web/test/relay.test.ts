import assert from "node:assert/strict";
import test from "node:test";
import { lookupRoom } from "../src/relay.ts";
import { publicCode } from "../../src/room-link.ts";

const entry = { room: "ad".repeat(32), key: "de".repeat(32) };
const code = publicCode(entry.room)!;
test("only a six-character listener code reaches the relay", async (t) => {
  const calls = t.mock.method(globalThis, "fetch", async () =>
    Response.json({ rooms: [entry] }),
  );
  for (const text of [
    "abcd-abcd-abcd-abcd-abcd",
    entry.room,
    "ABC/12",
    "ABC123?",
    "",
  ])
    assert.equal(await lookupRoom(text), undefined);
  assert.equal(calls.mock.callCount(), 0);
  assert.deepEqual(await lookupRoom(code.toLowerCase()), entry);
  assert.equal(
    new URL(calls.mock.calls[0].arguments[0]).pathname,
    "/v1/rooms/" + code,
  );
});
test("empty, ambiguous or mismatched lookups never retry the directory", async (t) => {
  for (const rooms of [
    [],
    [entry, entry],
    [{ ...entry, room: "ba".repeat(32) }],
    [{ ...entry, key: "invalid" }],
  ]) {
    const calls = t.mock.method(globalThis, "fetch", async () =>
      Response.json({ rooms }),
    );
    assert.equal(await lookupRoom(code), undefined);
    assert.equal(calls.mock.callCount(), 1);
    calls.mock.restore();
  }
});
test("rate limits and modern relay outages cannot trigger a public fallback", async (t) => {
  const calls = t.mock.method(globalThis, "fetch", async (url: string) =>
    url.endsWith("/health")
      ? Response.json({
          service: "selecta-rooms",
          relay: 2,
          listenerCodes: true,
        })
      : new Response(null, { status: 429 }),
  );
  assert.equal(await lookupRoom(code), null);
  assert.equal(calls.mock.callCount(), 1);
  calls.mock.mockImplementation(async (url: string) => {
    if (url.endsWith("/health"))
      return Response.json({
        service: "selecta-rooms",
        relay: 2,
        listenerCodes: true,
      });
    throw new TypeError("Failed to fetch");
  });
  assert.equal(await lookupRoom(code), null);
  assert.equal(calls.mock.callCount(), 3);
});
test("older relays without lookup support still resolve existing public codes", async (t) => {
  for (const cors of [true, false]) {
    const calls = t.mock.method(globalThis, "fetch", async (url: string) => {
      if (url.endsWith("/health"))
        return Response.json({ service: "selecta-rooms", relay: 2 });
      if (url.endsWith("/v1/rooms")) return Response.json({ rooms: [entry] });
      if (!cors) throw new TypeError("Failed to fetch");
      return new Response(null, { status: 404 });
    });
    assert.deepEqual(await lookupRoom(code), entry);
    calls.mock.restore();
  }
});
