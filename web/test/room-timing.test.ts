import assert from "node:assert/strict";
import test from "node:test";
import { playReport } from "../check-room-timing.mjs";

function room(gaps: number, held: number, reconnects: number) {
  return {
    reconnects,
    group: {
      gaps,
      held,
      during_play: held,
      recovered: 960,
      waits: [{ frames: 96 }],
      interruption: { held_frames: 48 },
    },
  };
}

test("setup holds stay in the room totals without counting as steady play", () => {
  const setup = room(44, 2220 * 48, 2);
  const report = playReport(
    setup,
    setup,
    1,
    [
      { renderMs: 550, late: 9, worstMs: 24 },
      { renderMs: 100, late: 1, worstMs: 3 },
    ],
    30008,
  );
  assert.equal(report.reconnects, 2);
  assert.equal(report.room_gaps, 44);
  assert.equal(report.held_ms, 2220);
  assert.deepEqual(report.room_waits, setup.group.waits);
  assert.deepEqual(report.last_drop, setup.group.interruption);
  assert.deepEqual(report.audio_thread, {
    late_quanta: 10,
    worst_ms: 24,
    busy_percent: [55, 10],
  });
  assert.equal(report.before_play.held_ms, 2220);
  assert.deepEqual(report.play_window, {
    elapsed_ms: 30008,
    reconnects: 0,
    room_gaps: 0,
    held_ms: 0,
    held_while_playing_ms: 0,
    recovered_ms: 0,
    audio_thread: { late_quanta: 1, worst_ms: 3, busy_percent: [10] },
  });
});

test("a hold already open at the boundary adds frames without another gap", () => {
  const start = room(17, 480, 2);
  const end = room(17, 576, 3);
  end.group.during_play = 528;
  end.group.recovered += 24;
  const { play_window: play } = playReport(start, end, 0, [], 400);
  assert.equal(play.reconnects, 1);
  assert.equal(play.room_gaps, 0);
  assert.equal(play.held_ms, 2);
  assert.equal(play.held_while_playing_ms, 1);
  assert.equal(play.recovered_ms, 0.5);
  assert.equal(play.audio_thread.worst_ms, null);
});

test("a restarted counter cannot report a negative or a falsely clean interval", () => {
  const { play_window: play } = playReport(
    room(3, 144, 2),
    room(1, 48, 0),
    3,
    [],
    30000,
  );
  assert.equal(play.room_gaps, null);
  assert.equal(play.held_ms, null);
  assert.equal(play.reconnects, null);
  assert.equal(play.audio_thread, null);
});
