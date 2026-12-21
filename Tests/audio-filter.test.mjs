import test from "node:test";
import assert from "node:assert/strict";
import { matchesAudio } from "../src/audio-filter.ts";

test("only playable local audio, including linked Beatport files", () => {
  const t = { path: "D:/music/t.flac", beatport: { state: "linked" } };
  assert.ok(matchesAudio(t, true, "lossless"));
  for (const patch of [
    { path: "" },
    { remote: true },
    { unavailable: "Missing" },
    { beatport: { state: "offline" } },
    { path: "https://example.invalid/t.flac" },
  ])
    assert.equal(matchesAudio({ ...t, ...patch }, true, "any"), false);
});
test("quality uses format and bitrate, preserving unknowns", () => {
  const song = (path, BitRate, Kind) => ({ path, meta: { BitRate, Kind } });
  assert.ok(
    matchesAudio(song("a.m4a", undefined, "Apple Lossless"), false, "lossless"),
  );
  assert.ok(matchesAudio(song("a.wav"), false, "320"));
  assert.ok(matchesAudio(song("a.mp3", "320"), false, "320"));
  assert.ok(!matchesAudio(song("a.mp3", "256"), false, "320"));
  assert.ok(matchesAudio(song("a.mp3", "256 kbps"), false, "256"));
  assert.ok(matchesAudio(song("a.aac", "128"), false, "low"));
  assert.ok(matchesAudio(song("a.m4a"), false, "unknown"));
  assert.ok(!matchesAudio(song("a.m4a"), false, "low"));
  assert.ok(!matchesAudio(song("a.mp3", "320"), false, "lossless"));
});
