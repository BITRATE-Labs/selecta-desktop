import { hz, requireThat, seconds } from "./input.ts";

export type Timing = {
  deck: number;
  position: number;
  drop: number;
  tempo: number;
  sourceBpm: number;
  playing: boolean;
};

function rate(t: Pick<Timing, "deck" | "tempo" | "sourceBpm">) {
  const speed = t.tempo / t.sourceBpm;
  requireThat(
    Number.isFinite(speed) && speed > 0,
    "Check the tempo on deck " + t.deck + ".",
  );
  return speed;
}

// Positions are source frames. Compare elapsed time on the same playback
// clock, including the deck's current pitch, Sync leader and tempo doubling.
export function compareDrops(rows: Timing[]) {
  const remaining = rows.map((t) => (t.drop - t.position) / rate(t));
  return rows.map((t, i) => {
    const offset = remaining[i] - remaining[0];
    const beats = (frames: number) =>
      Math.round(((frames * t.tempo) / (60 * hz)) * 1000) / 1000;
    return {
      deck: t.deck,
      playing: t.playing,
      tempo: t.tempo,
      drop: seconds(t.drop),
      position: seconds(t.position),
      secondsToDrop: seconds(remaining[i]),
      beatsToDrop: beats(remaining[i]),
      laterThanFirstSeconds: seconds(offset),
      laterThanFirstBeats: beats(offset),
    };
  });
}

export type GroupStart = {
  /** Beats from the start to the shared drop, at the first deck's tempo. */
  leadBeats: number;
  /** Fewer than asked, because no track has a longer way to its drop. */
  shortened: boolean;
  rows: { deck: number; position: number; drop: number; lateBeats: number }[];
};
// One lead time puts every drop on the same moment, also at different speeds.
// A track without that much music before its drop joins later instead of
// holding the others back. Cueing by hand has one start for all of them, so
// `together` uses the lead every track can give.
export function groupStart(
  rows: Omit<Timing, "position" | "playing">[],
  phrases: number,
  together = false,
): GroupStart {
  const before = rows.map((t) => {
    requireThat(t.drop > 0, "Deck " + t.deck + " has no drop to line up.");
    return t.drop / rate(t);
  });
  const beat = (60 * hz) / rows[0].tempo;
  const wanted = 64 * phrases * beat;
  const reach = Math[together ? "min" : "max"](...before);
  const lead = Math.min(wanted, reach);
  return {
    leadBeats: Math.round((lead / beat) * 100) / 100,
    shortened: wanted - lead > beat / 16,
    rows: rows.map((t, i) => {
      const late = Math.max(0, lead - before[i]);
      return {
        deck: t.deck,
        drop: t.drop,
        position: Math.max(0, Math.round(t.drop - (lead - late) * rate(t))),
        // Under a sixteenth of a beat is rounding, not a late start.
        lateBeats: late > beat / 16 ? Math.round((late / beat) * 100) / 100 : 0,
      };
    }),
  };
}
