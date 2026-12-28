// Device-local browsing preference. Keep file, cue and sharing state separate.
export const hiddenKey = "selecta.hiddenTracks.v1";
type StorageAccess = Pick<Storage, "getItem" | "setItem">;

function read(store: StorageAccess) {
  const values: unknown = JSON.parse(store.getItem(hiddenKey) ?? "[]");
  if (
    !Array.isArray(values) ||
    values.some((key) => typeof key !== "string" || !key)
  )
    throw Error("Cannot read hidden tracks.");
  return new Set<string>(values);
}

export function hiddenStore(access: () => StorageAccess) {
  const listeners = new Set<() => void>();
  let saved = new Set<string>();

  function publish(next: Set<string>) {
    saved = next;
    for (const refresh of listeners) refresh();
  }

  function refresh() {
    try {
      publish(read(access()));
    } catch {
      // A blocked or damaged store must not interrupt playback. A later
      // edit will report the error instead of overwriting unreadable data.
    }
  }

  // Merge with other tabs. Undo only affects keys changed by this action.
  function change(keys: Iterable<string>, hide: boolean) {
    const store = access();
    const next = read(store);
    const changed = new Set<string>();
    for (const key of keys) {
      if (!key || next.has(key) === hide) continue;
      changed.add(key);
      if (hide) next.add(key);
      else next.delete(key);
    }
    if (changed.size) store.setItem(hiddenKey, JSON.stringify([...next]));
    publish(next);
    return {
      count: changed.size,
      undo: async () => {
        change(changed, !hide);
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
