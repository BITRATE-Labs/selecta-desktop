import { useSyncExternalStore } from "react";
import type { Side } from "./api";

// A track that downloads for a deck, before the deck knows about it.
const fetches = new Map<Side, string>();
const listeners = new Set<() => void>();
export function showFetch(side: Side, state?: string) {
  if (fetches.get(side) === state) return;
  if (state) fetches.set(side, state);
  else fetches.delete(side);
  for (const update of listeners) update();
}
function subscribe(update: () => void) {
  listeners.add(update);
  return () => {
    listeners.delete(update);
  };
}
export const useDeckFetch = (side: Side) =>
  useSyncExternalStore(subscribe, () => fetches.get(side));
