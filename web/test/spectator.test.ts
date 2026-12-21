import assert from "node:assert/strict";
import test from "node:test";
import {
  djLink,
  djInvite,
  publicCode,
  findPublic,
  listenerLink,
  linkedRoom,
  controlId,
} from "../../src/room-link.ts";
import { surface } from "../src/spectator-controls.ts";

test("a spectator URL carries only the directory ID", () => {
  const room = "ad".repeat(32);
  const url = new URL(listenerLink(room));
  assert.equal(url.origin, "https://selecta.basicbit.net");
  assert.equal(url.search, "");
  assert.equal(linkedRoom(url.hash), room);
  assert.equal(linkedRoom("#listen=" + room + "/secret"), undefined);
  assert.equal(linkedRoom("#check"), undefined);
  assert.throws(() => listenerLink("private-code"));
});
test("room cursors identify shared controls and ignore private cue", () => {
  assert.equal(surface(controlId("b.fader")), "Deck B · Volume");
  assert.equal(surface(controlId("wave0")), "Deck A · Waveform");
  assert.equal(surface(controlId("mix.cross")), "Crossfader");
  assert.equal(surface(controlId("a.cue")), undefined);
  assert.equal(surface(0), undefined);
});

test("DJ codes stay in the fragment and short listener codes must be unique", () => {
  const raw = "ABCD-1234-EFGH-5678-WXYZ";
  const url = new URL(djLink(raw)!);
  assert.equal(url.search, "");
  assert.equal(url.pathname, "/app");
  assert.equal(djInvite(url.hash), raw);
  assert.equal(djInvite(url.hash + "/more"), undefined);
  assert.equal(djLink("listen/secret"), undefined);
  const entry = { room: "ab".repeat(32) };
  const code = publicCode(entry.room)!;
  assert.match(code, /^[A-Z0-9]{6}$/);
  assert.equal(findPublic([entry], code.toLowerCase()), entry);
  assert.equal(findPublic([entry, entry], code), undefined);
});
