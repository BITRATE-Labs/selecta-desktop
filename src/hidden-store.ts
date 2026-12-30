// Device-local browsing preference. Keep file, cue and sharing state separate.
export const hiddenKey = "selecta.hiddenTracks.v1";
export const favoriteKey = "selecta.favoriteTracks.v1";
type StorageAccess = Pick<Storage, "getItem" | "setItem">;

function read(store: StorageAccess, storageKey: string) {
  const values: unknown = JSON.parse(store.getItem(storageKey) ?? "[]");
  if (
    !Array.isArray(values) ||
    values.some((key) => typeof key !== "string" || !key)
  )
    throw Error("Cannot read saved tracks.");
  return new Set<string>(values);
}

export function trackChoiceStore(
  access: () => StorageAccess,
  storageKey: string,
) {
  const listeners = new Set<() => void>();
  let saved = new Set<string>();

  function publish(next: Set<string>) {
    saved = next;
    for (const refresh of listeners) refresh();
  }

  function refresh() {
    try {
      publish(read(access(), storageKey));
    } catch {
      // A blocked or damaged store must not interrupt playback. A later
      // edit will report the error instead of overwriting unreadable data.
    }
  }

  // Merge with other tabs. Undo only affects keys changed by this action.
  function change(keys: Iterable<string>, add: boolean) {
    const store = access();
    const next = read(store, storageKey);
    const changed = new Set<string>();
    for (const key of keys) {
      if (!key || next.has(key) === add) continue;
      changed.add(key);
      if (add) next.add(key);
      else next.delete(key);
    }
    if (changed.size) store.setItem(storageKey, JSON.stringify([...next]));
    publish(next);
    return {
      count: changed.size,
      undo: async () => {
        change(changed, !add);
      },
    };
  }

  refresh();
  return {
    snapshot: () => saved,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    refresh,
    change,
  };
}
