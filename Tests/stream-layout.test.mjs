import assert from "node:assert/strict";
import test from "node:test";
import { publicCode } from "../src/room-link.ts";
import { parseLayout } from "../src/stage-layout.ts";
import {
  codeForTake,
  streamLayout,
  publicListenerRoom,
} from "../src/stream-layout.ts";
import { exportLayout, readLayout } from "../src/visual-exchange.ts";
import { snapshot } from "../src/visual-layout-store.ts";
import { page, video } from "../web/src/commands.ts";

const id = "a".repeat(64);
const settings = { listing: "Public", listed: "Listed" };
const room = { online: true, public_id: id, group: { settings } };

test("the listener link requires a current, confirmed public room", () => {
  assert.equal(publicListenerRoom({ room }), id);
  assert.match(publicCode(id), /^[A-Z0-9]{6}$/);
  for (const next of [
    {},
    { room, review: {} },
    { room: { ...room, online: false } },
    { room: { ...room, public_id: undefined } },
    { room: { ...room, public_id: "a".repeat(63) } },
    { room: { ...room, group: null } },
    { room: { ...room, group: { settings, ended: "removed" } } },
  ])
    assert.equal(publicListenerRoom(next), undefined);
  for (const state of [
    { listing: null, listed: "Listener code active" },
    { listing: null, listed: "Listed" },
    { listing: " ", listed: "Listed" },
    { listing: "Public", listed: "Listing" },
    { listing: "Public", listed: "Listener code active" },
    { listing: "Public", listed: "Listener code off" },
    undefined,
  ])
    assert.equal(
      publicListenerRoom({ room: { ...room, group: { settings: state } } }),
      undefined,
    );
});

test("DJ tiles share no pixel with the lanes, the credits or the room link", () => {
  // Every layer is cut to its own rectangle, however many decks or DJs.
  const older = {
    ...streamLayout,
    djs: undefined,
    zones: streamLayout.zones.filter((z) => z.content !== "djs"),
  };
  for (const layout of [streamLayout, older]) {
    const { zones } = parseLayout(layout);
    const djs = zones.find((z) => z.content === "djs");
    const link = { x: 45, y: 36, w: 1.3 * 289, h: 1.3 * 86 };
    for (const z of [...zones.slice(1), link]) {
      if (z === djs) continue;
      const apart =
        z.x + z.w <= djs.x ||
        djs.x + djs.w <= z.x ||
        z.y + z.h <= djs.y ||
        djs.y + djs.h <= z.y;
      assert.ok(apart, z.id ?? "room link");
    }
  }
});

test("a Stream layout contains editable layers and no listener identity", () => {
  const layout = snapshot(streamLayout, "simple");
  const parsed = parseLayout(layout);
  assert.equal(parsed.streamPreset, true);
  assert.deepEqual(
    parsed.zones.map((z) => z.content),
    ["shader", "deck", "waveform", "djs"],
  );
  assert.equal(parsed.zones[1].display, "playing");
  assert.equal(parsed.zones[2].waveStyle, "mix");
  assert.equal(parsed.zones[2].waveAlign, "bottom");
  assert.equal(parsed.zones[2].waveRows, 4);
  assert.ok(parsed.zones[1].y + parsed.zones[1].h < parsed.zones[2].y);
  assert.ok(parsed.zones[2].y + parsed.zones[2].h <= 640);
  const shared = exportLayout({
    ...layout,
    listenerRoom: id,
    listenerCode: publicCode(id),
  });
  const recalled = readLayout(shared, layout.size).layout;
  assert.equal(recalled.streamPreset, true);
  const serialized = JSON.stringify([layout, shared, recalled]);
  assert.ok(!serialized.includes(id));
  assert.ok(!serialized.includes(publicCode(id)));
  assert.ok(!serialized.includes("listener"));
  assert.equal(parseLayout({ zones: layout.zones }).streamPreset, undefined);
});

test("each frame including the outgoing side of a fade requires a matching Take", () => {
  const code = publicCode(id);
  const grant = { code, first: 2, last: 4 };
  for (const rev of [2, 3, 4]) assert.equal(codeForTake(grant, rev), code);
  for (const rev of [0, 1, 5, undefined])
    assert.equal(codeForTake(grant, rev), undefined);
  assert.equal(codeForTake(undefined, 3), undefined);
});

test("the browser rejects listener grants as storage or server commands", () => {
  const previous = video.edit;
  let edits = 0;
  video.edit = async () => {
    edits++;
  };
  try {
    assert.throws(
      () =>
        page.visuals({
          req: { action: "listener_link", room: id, code: publicCode(id) },
        }),
      /live output/,
    );
    assert.equal(edits, 0);
  } finally {
    video.edit = previous;
  }
});
