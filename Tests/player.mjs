import assert from "node:assert/strict";
const eq = assert.deepEqual;

// A busy run only counts if it was busy from launch through the last write.
// The graphics worker also has a timeout, independent of the wall-clock trace.
export function checkRoomLoad(load, exe) {
  eq(load.exe, exe);
  assert(
    load.from_ms <= load.launch_ms &&
      load.launch_ms < load.flushed_ms &&
      load.flushed_ms <= load.to_ms,
    "Room capture outside the workload",
  );
  assert(
    load.webgl.ms >= load.to_ms - load.from_ms,
    "Graphics workload too short",
  );
  assert(load.encoder.frames >= 240 && load.loopback.megabits_per_second >= 60);
  assert(load.webgl.draws >= 45);
  eq([load.browser.records, load.browser.playlists], [18539, 581]);
}
