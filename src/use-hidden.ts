import { listenStorage, localStorage } from "./window-storage.ts";
import { useSyncExternalStore } from "react";
import type { Library } from "./api";
import { favoriteKey, hiddenKey, trackChoiceStore } from "./hidden-store.ts";
import { trackChoices } from "./hidden-tracks.ts";
import { opened } from "./shared-browser.ts";

type Entry = {
  saved: ReadonlySet<string>;
  opened: number;
  view: ReturnType<typeof trackChoices>;
};

function browsingList(storageKey: string) {
  const store = trackChoiceStore(() => localStorage, storageKey);
  if (typeof window !== "undefined")
    listenStorage((key) => {
      if (key === storageKey || key === null) store.refresh();
    });
  const index = new WeakMap<Library, Entry>();
  function viewOf(lib: Library, saved: ReadonlySet<string>) {
    const last = index.get(lib);
    if (last?.saved === saved && last.opened === opened.size) return last.view;
    const view = trackChoices(lib, saved);
    index.set(lib, { view, saved, opened: opened.size });
    return view;
  }

  function useTracks(lib: Library) {
    const saved = useSyncExternalStore(
      store.subscribe,
      store.snapshot,
      store.snapshot,
    );
    return viewOf(lib, saved);
  }
  return {
    change: store.change,
    get: (lib: Library) => viewOf(lib, store.snapshot()),
    useTracks,
  };
}

export const {
  change: changeHidden,
  get: getHidden,
  useTracks: useHidden,
} = browsingList(hiddenKey);
export const { change: changeFavorites, useTracks: useFavorites } =
  browsingList(favoriteKey);
