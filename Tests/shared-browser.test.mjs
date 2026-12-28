import test from "node:test";
import assert from "node:assert/strict";
import { roomBrowser, sharedOrigin } from "../src/shared-browser.ts";

const track = { id: "same", title: "This recording" };
const crate = {
  key: "mine-1",
  owner: "host",
  title: "Set",
  name: "Alex",
  tracks: [track],
  dj: true,
};
test("room rows preserve owner and playlist when recordings overlap", () => {
  const { sources, drops } = roomBrowser([
    crate,
    { ...crate, owner: "friend" },
    { ...crate, key: "mine-2" },
  ]);
  assert.equal(sources.size, 3);
  assert.equal(drops.size, 3);
  for (const source of sources.values()) {
    const row = source.tracks[0];
    assert.equal(row.id, track.id);
    assert.equal(row.remote, true);
    const origin = sharedOrigin(row);
    assert.equal(origin.owner, source.owner);
    assert.equal(drops.get(origin.token), row);
  }
  assert.equal(sharedOrigin(track), undefined);
});
test("preview-only rows refuse a deck and say why, even after permission changes", () => {
  const drag = [...roomBrowser([crate]).drops.keys()][0];
  const { sources, drops } = roomBrowser([
    { ...crate, dj: false, preview: true },
  ]);
  const [row] = [...sources.values()][0].tracks;
  assert.ok(row.unavailable);
  assert.equal(drops.get(drag), row);
  assert.equal(roomBrowser([]).drops.get(drag), undefined);
});

test("a submitted row can use the guest, wait in place or switch to a local copy", () => {
  const list = (supplier, local) => {
    const t = { ...track, room_row: "0000000000000001", supplier };
    const browser = roomBrowser([{ ...crate, tracks: [t] }], local);
    return [...browser.sources.values()][0].tracks[0];
  };
  const from = list("dj-2");
  assert.equal(sharedOrigin(from).owner, "dj-2");
  const waiting = list("");
  assert.equal(waiting.unavailable, "Waiting for a shared copy");
  const here = list("", new Map([[track.id, { ...track, path: "test.wav" }]]));
  assert.equal(here.path, "test.wav");
  assert.equal(sharedOrigin(here), undefined);
  assert.equal(here.room_row, from.room_row);
});
