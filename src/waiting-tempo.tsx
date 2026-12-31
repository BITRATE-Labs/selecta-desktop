import { createContext, useContext } from "react";
import type { Song } from "./api";

/** The desk's queue of tracks to analyse, while it has any. */
export const Analysis = createContext<
  | { now?: string; paused?: boolean; requested?: ReadonlySet<string> }
  | undefined
>(undefined);

/** The desk's rule in track.rs: nobody has tried yet, and it is no jingle
 * or recording of a whole night. */
function waits(t: Song) {
  const seconds = Number(t.meta?.TotalTime) || 0;
  return (
    (!t.meta?.GridAnalysis || t.meta.GridAnalysis === "uncertain") &&
    (!seconds || (seconds >= 24 && seconds <= 1600))
  );
}
/** The BPM cell of a track without a BPM. */
export function WaitingTempo({ song }: { song: Song }) {
  const queue = useContext(Analysis);
  if (song.remote || song.friendPlay) return "–";
  // A linked library keeps its own grids.
  if (!queue || song.source || (!queue.requested?.has(song.id) && !waits(song)))
    return "Set grid";
  const now = queue.now === song.id && !queue.paused;
  const label = now ? "Analyzing" : "Waiting for analysis";
  return (
    <span
      className={now ? "busyRing" : "busyRing waits"}
      role="img"
      aria-label={label}
      data-hint={label}
    />
  );
}
