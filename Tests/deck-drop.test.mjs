import test from "node:test";
import assert from "node:assert/strict";
import { deckTrack } from "../src/deck-drop.ts";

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
