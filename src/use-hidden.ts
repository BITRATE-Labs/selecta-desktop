import { listenStorage, localStorage } from "./window-storage.ts";
import { useSyncExternalStore } from "react";
import type { Library } from "./api";
import { hiddenKey, hiddenStore } from "./hidden-store.ts";
import { hiddenTracks } from "./hidden-tracks.ts";
import { opened } from "./shared-browser.ts";

const store = hiddenStore(() => localStorage);
if (typeof window !== "undefined")
  listenStorage((key) => {
    if (key === hiddenKey || key === null) store.refresh();
  });

export const changeHidden = store.change;
type Entry = {
  saved: ReadonlySet<string>;
  opened: number;
  view: ReturnType<typeof hiddenTracks>;
};
const index = new WeakMap<Library, Entry>();
function viewOf(lib: Library, saved: ReadonlySet<string>) {
  const last = index.get(lib);
  if (last?.saved === saved && last.opened === opened.size) return last.view;
  const view = hiddenTracks(lib, saved);
  index.set(lib, { view, saved, opened: opened.size });
  return view;
}

export function getHidden(lib: Library) {
  return viewOf(lib, store.snapshot());
}

export function useHidden(lib: Library) {
  const saved = useSyncExternalStore(
    store.subscribe,
    store.snapshot,
    store.snapshot,
  );
  return viewOf(lib, saved);
}
