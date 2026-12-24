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

test("provider references drag for recovery without enabling arbitrary broken rows", () => {
  assert.equal(
    canDragSong({ id: "ref:soundcloud:1733835861", unavailable: "No audio" }),
    true,
  );
  assert.equal(
    canDragSong({ id: "ref:soundcloud:not-an-id", unavailable: "No audio" }),
    false,
  );
});
test("SoundCloud listening uses only a selected numeric reference and never autoplays", async () => {
  const { soundCloudFrame } = await import("../src/soundcloud-frame.ts");
  for (const id of [
    "",
    "ref:beatport:1",
    "ref:soundcloud:0",
    "ref:soundcloud:42?auto_play=true",
    "ref:soundcloud:1/other",
  ])
    assert.equal(soundCloudFrame(id), undefined);
  const url = new URL(soundCloudFrame("ref:soundcloud:2336775251"));
  assert.equal(url.origin + url.pathname, "https://w.soundcloud.com/player/");
  assert.equal(
    url.searchParams.get("url"),
    "https://api.soundcloud.com/tracks/2336775251",
  );
  assert.equal(url.searchParams.get("auto_play"), "false");
});
test("public playlist player strips sharing parameters and rejects private or unrelated links", async () => {
  const { soundCloudPlaylistFrame } =
    await import("../src/soundcloud-frame.ts");
  const link = "https://soundcloud.com/artist/sets/set-1";
  const url = new URL(soundCloudPlaylistFrame(link + "?si=abc#other"));
  assert.equal(url.searchParams.get("url"), link);
  assert.equal(url.searchParams.get("auto_play"), "false");
  for (const bad of [
    link + "/s-secret",
    link.replace(".com", ".com.other"),
    link.replace("artist", "a%2Fb"),
    "https://example.com/artist/sets/set-1",
    link.replace("https", "http"),
  ])
    assert.equal(soundCloudPlaylistFrame(bad), undefined);
});
