// Which decks have a waveform on the picture. Every layer, both sides of a
// fade and all outputs share one answer, so a Take never blinks a lane.
import { visibleDeckCount } from "./deck-order.ts";

export const laneTimes = { in: 450, hold: 2000, out: 900 };

type Sent = {
  id: string;
  length: number;
  playing: boolean;
  private: boolean;
  fader?: number;
  assign?: number;
  parts?: number;
};
type Lane = { id: string; alpha: number; on: boolean; heard: number };

/** Follow the way to the master, not the level: a quiet break keeps its lane,
 * and a track whose fader is coming up already has one. */
function live(d: Sent, was: boolean, master: number, cross: number) {
  const gain = (d.fader ?? 1) * (1 + Math.min(0, cross * (d.assign ?? 0)));
  return (
    d.playing && d.parts !== 0 && master > 0.0001 && gain > (was ? 0.01 : 0.05)
  );
}

export function deckLanes() {
  const lanes: Lane[] = [];
  return {
    step(decks: Sent[], master: number, cross: number, t: number, dt: number) {
      for (let i = 0; i < decks.length; i++) {
        const d = decks[i];
        const lane = (lanes[i] ??= { id: "", alpha: 0, on: false, heard: 0 });
        if (lane.id !== d.id) {
          lane.id = d.id;
          lane.alpha = 0;
          lane.on = false;
          lane.heard = -Infinity;
        }
        lane.on = live(d, lane.on, master, cross);
        if (lane.on) lane.heard = t;
        lane.alpha =
          t - lane.heard < laneTimes.hold
            ? Math.min(1, lane.alpha + dt / laneTimes.in)
            : Math.max(0, lane.alpha - dt / laneTimes.out);
        // A track that becomes private leaves the picture at once.
        if (d.private !== false || !d.id || !d.length) lane.alpha = 0;
      }
    },
    /** 0 to 1, eased at both ends. */
    alpha(i: number, id: string) {
      const lane = lanes[i];
      if (lane?.id !== id) return 0;
      return lane.alpha * lane.alpha * (3 - 2 * lane.alpha);
    },
  };
}

/** The decks the DJ has, and more when a track sits on one beyond them. */
export const laneCount = (shown: number | undefined, decks: Sent[]) =>
  visibleDeckCount(
    shown ?? 0,
    decks.map((d) => !!d.id),
  );
