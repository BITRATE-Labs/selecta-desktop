import assert from "node:assert/strict";
import test from "node:test";
import { listenerLink, linkedRoom, controlId } from "../../src/room-link.ts";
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
