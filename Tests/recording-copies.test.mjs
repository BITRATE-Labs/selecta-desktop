import test from "node:test";
import assert from "node:assert/strict";
import { recordingCopies } from "../src/recording-copies.ts";
const row = (id, rate, ext = "mp3") => ({
  id,
  path: id + "." + ext,
  title: "Stay (Extended Mix)",
  artist: "A",
  meta: { ISRC: "US-ABC-26-00123", TotalTime: "280", BitRate: rate },
});
test("prefer lossless and then bitrate, preserve alternate files", () => {
  const a = row("a", "128"),
    b = row("b", "320000"),
    c = row("c", "", "flac");
  assert.deepEqual(recordingCopies([a, b]).rows, [b]);
  const result = recordingCopies([a, b, c]);
  assert.deepEqual(result.rows, [c]);
  assert.deepEqual(result.others, [a, b]);
});
test("keep edits, unverified matches, private and unavailable files distinct", () => {
  const a = row("a", "128"),
    b = row("b", "320");
  for (const patch of [
    { title: "Stay (Radio Edit)" },
    { meta: {} },
    { privateTrack: true },
    { unavailable: "Offline" },
    { meta: { ...b.meta, TotalTime: "279" } },
    { beatport: { state: "separate", id: "1" } },
  ]) {
    assert.equal(recordingCopies([a, { ...b, ...patch }]).rows.length, 2);
  }
});
