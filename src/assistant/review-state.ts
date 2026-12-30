import { useSyncExternalStore } from "react";
import { findings } from "./findings";
import type { Exchange } from "./turn";

const listeners = new Set<() => void>();
const empty = new Map<string, string>();
let active = empty;
const subscribe = (notify: () => void) => {
  listeners.add(notify);
  return () => {
    listeners.delete(notify);
  };
};
export const useReviews = () => useSyncExternalStore(subscribe, () => active);
export const currentReviews = () => active;
export function showReviews(rows?: Exchange[]) {
  active = rows ? findings(rows) : empty;
  for (const notify of listeners) notify();
}
