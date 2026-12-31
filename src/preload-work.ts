import { useSyncExternalStore } from "react";
import type { Snapshot } from "./api";
import { withDjs } from "./room-control";

// This is a hold for this session. All panes share one native read-ahead queue.
let paused = false;
const listeners = new Set<() => void>();
function subscribe(change: () => void) {
  listeners.add(change);
  return () => {
    listeners.delete(change);
  };
}

async function setPaused(next: boolean) {
  if (next === paused) return;
  paused = next;
  for (const change of listeners) change();
}

export function usePreloadPaused() {
  return useSyncExternalStore(subscribe, () => paused);
}

export function usePreloadWork(s: Snapshot) {
  const held = usePreloadPaused();
  const active = !!s.preloading;
  return {
    paused: held,
    active,
    status: active
      ? held
        ? "Pausing"
        : "Preparing nearby tracks"
      : held
        ? "Paused"
        : withDjs(s.room)
          ? "Available in solo play"
          : "Idle",
    problem: "",
    canPause: "__TAURI_INTERNALS__" in window,
    setPaused,
  };
}
