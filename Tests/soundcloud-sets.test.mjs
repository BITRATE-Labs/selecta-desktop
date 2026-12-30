import test from "node:test";
import assert from "node:assert/strict";
import {
  recordingKey,
  uploadRange,
  uploadPage,
  confirmUpload,
  receivedUpload,
} from "../src/soundcloud-uploads.ts";

const take = {
  name: "take-1234-aaaa",
  folder: "never included",
  info: { frames: 48_000, started: 1234, wav: true },
};
const saved = { name: take.name, frames: 48_000, start: 100, end: 48_000 };
const tracks = Array.from({ length: 201 }, (_, i) => ({
  urn: "soundcloud:tracks:" + (i + 1),
  title: "Recording " + (i + 1),
  sharing: i % 2 ? "private" : "public",
  duration: 12345,
  created: null,
}));

test("the user's saved range and review edits stay separate from other recordings", () => {
  const history = () => [{ ...saved, name: "other", start: 20 }, saved];
  assert.deepEqual(recordingKey(take), {
    key: take.name,
    frames: 48000,
    started: 1234,
  });
  assert.deepEqual(uploadRange(take, undefined, history), {
    start: 100,
    end: 48000,
  });
  assert.deepEqual(uploadRange(take, { start: 2, end: 900 }, history), {
    start: 2,
    end: 900,
  });
  assert.deepEqual(
    uploadRange(take, undefined, () => []),
    { start: 0, end: 48000 },
  );
  assert.equal(
    uploadRange(take, undefined, () => [
      { ...saved, frames: saved.frames - 1 },
    ]),
    undefined,
  );
  assert.equal(uploadRange(take, { start: 150, end: 120 }, history), undefined);
  assert.equal(
    uploadRange(take, undefined, () => {
      throw Error("Unreadable");
    }),
    undefined,
  );
});

test("search includes every page, preserves the track ID, and accepts no implicit upload", () => {
  assert.deepEqual(uploadPage(tracks, " ", 200).rows, [tracks[200]]);
  assert.deepEqual(uploadPage(tracks, "RECORDING 198", 0).rows, [tracks[197]]);
  assert.equal(uploadPage(tracks, "missing", 0).count, 0);
  assert.equal(confirmUpload("Title", saved, false), undefined);
  assert.equal(confirmUpload("  ", saved, true), undefined);
  assert.equal(confirmUpload("a\nb", saved, true), undefined);
  assert.deepEqual(confirmUpload(" Title ", saved, true), {
    title: "Title",
    start: 100,
    end: 48000,
    rights: true,
    confirm: true,
  });
});

test("a failed local link write keeps the remote receipt visible without claiming a saved link", () => {
  const collection = {
    account: { urn: "soundcloud:users:2", name: "DJ" },
    linked: null,
    tracks: [],
  };
  const pending = receivedUpload(collection, tracks[1], false);
  assert.deepEqual(pending.tracks, [tracks[1]]);
  assert.equal(pending.linked, null);
  const saved = receivedUpload(pending, tracks[1], true);
  assert.deepEqual(saved.tracks, pending.tracks);
  assert.equal(saved.linked, tracks[1].urn);
});
