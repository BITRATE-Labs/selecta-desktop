import type { Side } from "./api";
import type { Anchor } from "./transport-view";

// The command and the local transport use the same pair of source frames.
// The pointer position has no role after that choice has been made.
export type SnapMotion = {
  align: { leader: Side; id: string; rev: number; at: number };
  value: number;
  ratio: number;
  starts: number;
  fallback?: Anchor;
};

// Evaluate at the packet timestamp, not at the mouse event. Both waveforms
// can then interpolate from that instant to their shared display timestamp.
export function snapHead(snap: SnapMotion, frame: Anchor) {
  const { align, value, ratio } = snap;
  const ref = frame.decks[align.leader];
  if (
    !ref ||
    ref.id !== align.id ||
    ref.rev !== align.rev ||
    ref.starts !== snap.starts ||
    ref.remaining ||
    ref.loop_out > ref.loop_in ||
    (ref.speed <= 0 && frame !== snap.fallback)
  )
    return;
  return {
    pos: value - (align.at - ref.pos) * ratio,
    speed: ref.speed * ratio,
    history: frame.history?.[align.leader] ?? 0,
  };
}
