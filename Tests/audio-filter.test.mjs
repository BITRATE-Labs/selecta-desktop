import test from "node:test";
import assert from "node:assert/strict";
import { matchesAudio, dateRange, matchesDate } from "../src/audio-filter.ts";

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

test("last 30 days uses local calendar days and includes both endpoints", () => {
  const now = new Date(2026, 0, 12, 23, 45);
  const range = dateRange("30", now);
  assert.equal(range.start, "2025-12-14");
  assert.equal(range.end, "2026-01-12");
  const added = (DateAdded) =>
    matchesDate({ meta: { DateAdded } }, "added", range);
  assert.ok(added("2025-12-14"));
  assert.ok(added("2026-01-12T00:00:00Z"));
  assert.ok(!added("2025-12-13"));
  assert.ok(!added("2026-01-13"));
  assert.ok(!added("2025-12-32"));
  assert.ok(!added(""));
});
test("release filtering never invents a release day or overrides a known date", () => {
  const range = dateRange("7", new Date(2026, 11, 21));
  const song = { meta: { DateAdded: "2026-12-20", Year: "2026" } };
  assert.ok(!matchesDate(song, "released", range));
  assert.ok(matchesDate(song, "fallback", range));
  song.meta.ReleaseDate = "2024-10-01";
  assert.ok(!matchesDate(song, "fallback", range));
  song.meta.ReleaseDate = "2026-12-15";
  assert.ok(matchesDate(song, "released", range));
  assert.ok(matchesDate({}, "added", dateRange("any")));
});
