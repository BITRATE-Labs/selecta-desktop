// The room clock counts holds across joins, track loads and reconnects.
// A hold spanning the boundary adds frames even if no new gap starts.
// If the counter restarted, the interval cannot be recovered from two samples.
function increment(now, before = 0) {
  return now >= before ? now - before : null;
}

function milliseconds(now, before) {
  const frames = increment(now, before);
  return frames === null ? null : frames / 48;
}

function totals(room, since) {
  const start = since?.group;
  const end = room.group;
  return {
    reconnects: increment(room.reconnects, since?.reconnects),
    room_gaps: increment(end.gaps, start?.gaps),
    held_ms: milliseconds(end.held, start?.held),
    held_while_playing_ms: milliseconds(end.during_play, start?.during_play),
    recovered_ms: milliseconds(end.recovered, start?.recovered),
  };
}

function audioThread(load) {
  return {
    late_quanta: load.reduce((a, x) => a + x.late, 0),
    worst_ms: load.length ? Math.max(...load.map((x) => x.worstMs)) : null,
    busy_percent: load.map((x) => Math.round(x.renderMs / 10)),
  };
}

export function playReport(start, end, reportsBefore, load, elapsed) {
  return {
    // Keep the original session totals for comparison with earlier runs.
    reconnects: end.reconnects,
    room_gaps: end.group.gaps,
    held_ms: end.group.held / 48,
    room_waits: end.group.waits,
    last_drop: end.group.interruption,
    audio_thread: audioThread(load),
    before_play: totals(start),
    play_window: {
      elapsed_ms: elapsed,
      ...totals(end, start),
      // Each report covers about a second. Count the reports that finished
      // during this interval, even if the first began just before play.
      audio_thread:
        load.length < reportsBefore
          ? null
          : audioThread(load.slice(reportsBefore)),
    },
  };
}
