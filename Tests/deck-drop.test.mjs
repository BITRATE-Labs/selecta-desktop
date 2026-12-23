import test from "node:test";
import assert from "node:assert/strict";
import { deckTrack, canDragSong, recoveryDeck } from "../src/deck-drop.ts";

const selected = { id: "another-track" };
const edit = { id: "local-edit", privateTrack: true };
const songs = new Map([[edit.id, edit]]);
const resolve = (id, bindings) =>
  deckTrack(id, songs, bindings, () => selected);

test("a deck drop loads the exact edit, while a load button uses selection", () => {
  assert.equal(resolve(edit.id), edit);
  assert.equal(resolve(undefined), selected);
});

test("empty, stale and unresolved drops never load the selected row", () => {
  assert.equal(resolve(""), undefined);
  assert.equal(resolve("missing"), undefined);
  assert.equal(resolve("rb:1", { "rb:1": { id: "gone" } }), undefined);
});

test("a linked row resolved mid-drag loads its current library entry", () => {
  for (const id of ["rb:1", "serato:2", "vdj:3"]) {
    const linked = { id };
    assert.equal(
      deckTrack(id, new Map([[id, linked]]), {}, () => selected),
      linked,
    );
    assert.equal(resolve(id, { [id]: { id: edit.id } }), edit);
  }
});
test("missing Beatport audio keeps the target only for the dropped recording", () => {
  const track = {
    id: "bp:123",
    beatport: { id: "123" },
    unavailable: "No file",
  };
  assert.equal(
    deckTrack(
      track.id,
      new Map([[track.id, track]]),
      undefined,
      () => selected,
    ),
    track,
  );
  assert.equal(canDragSong(track), true);
  assert.equal(canDragSong({ ...track, beatport: undefined }), false);
  assert.equal(canDragSong(edit), true);
  const target = { track: "123", deck: 0 };
  assert.equal(recoveryDeck(target, "123", 2), 0);
  assert.equal(recoveryDeck(target, "456", 2), 2);
  assert.equal(recoveryDeck({}, "123", undefined), undefined);
});
