import { hz, requireThat, seconds } from "./input.ts";

export type Timing = {
  deck: number;
  position: number;
  drop: number;
  tempo: number;
  sourceBpm: number;
  playing: boolean;
};

function rate(t: Timing) {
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

// One common lead time keeps drops together even when the decks are pitched
// differently. No tempo changes are necessary.
export function dropPositions(rows: Timing[], phrases: number) {
  const lead = (64 * phrases * 60 * hz) / rows[0].tempo;
  return rows.map((t) => {
    const at = Math.round(t.drop - lead * rate(t));
    requireThat(
      at >= 0 && at <= t.drop,
      "Deck " + t.deck + " does not have enough lead-in. Choose fewer phrases.",
    );
    return at;
  });
}
