import test from "node:test";
import assert from "node:assert/strict";
import { referenceMatches } from "../src/reference-matches.ts";

const ref = {
  id: "ref:soundcloud:123",
  title: "Électric Flower",
  artist: "Mundo",
};
const local = {
  id: "a".repeat(64),
  path: "C:/Audio/Flower.wav",
  title: "ÉLECTRIC FLOWER",
  artist: "Mundo",
};
const match = (songs, text = "") =>
  referenceMatches(ref, songs, text).map(({ song }) => song.id);

test("reference suggestions preserve mixes, artist and ambiguity", () => {
  const other = { ...local, id: "b".repeat(64), path: "D:/other.wav" };
  const edit = { ...local, id: "c".repeat(64), title: "Électric Flower (VIP)" };
  const cover = { ...local, id: "d".repeat(64), artist: "Other" };
  assert.deepEqual(match([other, local, edit, cover]), [other.id, local.id]);
  assert.deepEqual(match([local, edit, cover], "VIP electric"), [edit.id]);
  assert.deepEqual(match([other, local, edit, cover], "other.wav"), [other.id]);
});

test("provider IDs take precedence and contradictory IDs are never suggested", () => {
  const exact = {
    ...local,
    title: "renamed",
    id: "b".repeat(64),
    meta: { SoundCloudID: "123" },
  };
  const wrong = { ...local, id: "c".repeat(64), meta: { SoundCloudID: "456" } };
  assert.deepEqual(match([local, wrong, exact]), [exact.id, local.id]);
  assert.deepEqual(
    referenceMatches({ ...ref, artist: "SoundCloud" }, [local], ""),
    [],
  );
});

test("only usable local and indexed files appear, including during manual search", () => {
  const indexed = { ...local, id: "rb:123", nativeRow: "rb:123" };
  const rows = [
    ref,
    { ...local, remote: true },
    { ...local, unavailable: "Missing" },
    { ...local, path: "" },
    { ...local, id: "ref:beatport:12" },
    { ...indexed, path: "https://example.invalid" },
    indexed,
  ];
  assert.deepEqual(match(rows), [indexed.id]);
  assert.deepEqual(match(rows, "Mundo"), [indexed.id]);
});
