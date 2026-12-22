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
test("preview-only rows never supply a deck drop, even after permission changes", () => {
  const drag = [...roomBrowser([crate]).drops.keys()][0];
  const { sources, drops } = roomBrowser([
    { ...crate, dj: false, preview: true },
  ]);
  assert.ok([...sources.values()][0].tracks[0].unavailable);
  assert.equal(drops.get(drag), undefined);
  assert.equal(roomBrowser([]).drops.get(drag), undefined);
});
