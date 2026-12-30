import { knownBpm, type Side, type Snapshot } from "../../src/api";
import type { SessionTake } from "../../src/session-label";
import type { Take } from "./record-store";

// The browser saves a PCM mix without the desktop replay journal. Estimate
// entrances from the same post-fader meters and the audio context clock.
// A throttled or hidden page must not turn a stale meter into minutes of play.
export function browserTimeline(take: Take, origin: number) {
  const rows = (take.passages = []);
  const passages: SessionTake["passages"] = rows;
  const last: SessionTake["passages"][number][] = [];
  let previous = 0;
  return (s: Snapshot, now: number) => {
    const end = Math.round((now - origin) * 48000);
    if (end <= previous) return;
    const start = Math.max(previous, end - 24000);
    previous = end;
    const { board, levels } = s.view;
    if (board.master <= 0) return;
    const channels = [
      levels.a,
      levels.b,
      levels.c,
      levels.d,
      levels.e,
      levels.f,
      levels.g,
      levels.h,
    ];
    for (const [i, d] of board.decks.entries()) {
      if (!(Number(channels[i]) > 0) || !d.id || !d.length) continue;
      const side = i as Side;
      let row = last[side];
      if (!row || row.id !== d.id || row.end !== start) {
        if (passages.length >= 16384) return;
        row = { id: d.id, side, start, end: start, bars: 0 };
        passages.push(row);
        last[side] = row;
      }
      const bpm = knownBpm(board, side);
      row.end = end;
      row.bars =
        (row.bars ?? 0) +
        ((end - start) * (bpm && bpm > 0 ? bpm : 120)) / (240 * 48000);
    }
  };
}

export function recordingMeta(take: Take): SessionTake {
  const frames = Math.round((take.frames * 48000) / take.rate);
  return {
    name: "web-" + take.id,
    info: {
      frames,
      started: take.started,
      wav: true,
      replay: false,
      actor: "solo",
    },
    passages: (take.passages ?? [])
      .filter((row) => row.start < frames)
      .map((row) =>
        row.end <= frames
          ? row
          : {
              ...row,
              end: frames,
              bars:
                ((row.bars ?? 0) * (frames - row.start)) /
                (row.end - row.start),
            },
      ),
  };
}
