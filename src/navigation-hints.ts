import { createContext, useContext, useLayoutEffect, useMemo } from "react";
import type { Side } from "./api";

// Kept local to the desk. Neither the playhead nor an incoming page needs
// to re-render the pad bank just to ask which buttons are on screen.
export type Targets = {
  snap: (i: Side) => number | undefined;
  jumps: Map<Side, number[]>;
  hover: Map<Side, Hover>;
};
type Hover = { id: string; rev: number; at: number; seen: number };
export const NavigationHints = createContext<Targets | null>(null);

// A deck may have several waveform surfaces. Only the surface that supplied
// the latest position can retire it when it unmounts or loses the pointer.
export function useHoverTarget(i: Side, id: string, rev: number) {
  const hover = useContext(NavigationHints)?.hover;
  const update = useMemo(() => {
    const point = { id, rev, at: 0, seen: 0 };
    return (at?: number) => {
      if (!hover) return;
      if (at == null || !Number.isFinite(at) || at < 0) {
        if (hover.get(i) === point) hover.delete(i);
        return;
      }
      point.at = at;
      point.seen = performance.now();
      hover.set(i, point);
    };
  }, [hover, i, id, rev]);
  useLayoutEffect(() => () => update(), [update]);
  return update;
}

export function useJumpHints(
  i: Side,
  visible: boolean,
  keys: number[],
  shift: boolean,
) {
  const targets = useContext(NavigationHints);
  useLayoutEffect(() => {
    if (!targets || !visible) return;
    const jumps = shift ? keys.map((n) => -n) : keys;
    targets.jumps.set(i, jumps);
    return () => {
      if (targets.jumps.get(i) === jumps) targets.jumps.delete(i);
    };
  }, [targets, i, visible, keys, shift]);
}
