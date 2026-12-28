// A desktop WebView already has its own storage. In the browser each tab
// picks one profile before loading the desk, so late saves keep their owner.
import { isTrackStorageKey } from "./profile-storage.ts";

const original = "default";
const reserved = "selecta:profile:";
let selected: string | undefined;
export let browserTracks = false;

function checked(id: string) {
  if (typeof id !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(id))
    throw Error("Invalid profile ID.");
  return id;
}

export function selectWindowStorage(id: string) {
  if (selected !== undefined && selected !== id)
    throw Error("Reload the window to switch profiles.");
  selected = checked(id);
  browserTracks = true;
}

const current = () => (selected ??= original);
const prefix = (id: string) => (id === original ? "" : reserved + id + ":");

export function profileDatabase(name: string, id = current()) {
  return checked(id) === original ? name : name + ":" + id;
}

// Track data stays at its original key for every setup. A prefixed copy
// must never shadow a shared edit or give a duplicate its own track pool.
function ownKey(name: string, space: string, tracks = true) {
  if (isTrackStorageKey(name)) return tracks ? name : undefined;
  if (!name.startsWith(space)) return;
  const key = name.slice(space.length);
  if (!key.startsWith(reserved) && !isTrackStorageKey(key)) return key;
}

function scoped(namespace: () => string, tracks = true) {
  function field(key: string) {
    if (key.startsWith(reserved)) throw Error("Reserved storage key.");
    if (isTrackStorageKey(key)) {
      if (!tracks) throw Error("Track data is shared across profiles.");
      return key;
    }
    return namespace() + key;
  }
  function keys() {
    const area = globalThis.localStorage;
    const space = namespace();
    const result: string[] = [];
    for (let i = 0, count = area.length; i < count; i++) {
      const name = area.key(i);
      if (name === null) continue;
      const key = ownKey(name, space, tracks);
      if (key !== undefined) result.push(key);
    }
    return result;
  }
  return {
    keys,
    get length() {
      return keys().length;
    },
    key: (i: number) => keys()[i] ?? null,
    getItem: (key: string) => globalThis.localStorage.getItem(field(key)),
    setItem: (key: string, value: string) =>
      globalThis.localStorage.setItem(field(key), value),
    removeItem: (key: string) => globalThis.localStorage.removeItem(field(key)),
    clear() {
      for (const key of keys())
        if (!browserTracks || !isTrackStorageKey(key))
          globalThis.localStorage.removeItem(field(key));
    },
  } satisfies Storage;
}

// Importing this module never opens storage. Some windows disallow it.
export const localStorage = scoped(() => prefix(current()));

/** Provision or roll back a profile without touching the shared library. */
export function windowStorageFor(id: string) {
  const space = prefix(checked(id));
  return scoped(() => space, false);
}

export function listenStorage(onChange: (key: string | null) => void) {
  function receive(event: StorageEvent) {
    if (event.storageArea && event.storageArea !== globalThis.localStorage)
      return;
    // A native clear affects the whole origin. Scoped clear removes each
    // matching item separately and so only wakes the affected profile.
    const key =
      event.key === null ? null : ownKey(event.key, prefix(current()));
    if (key !== undefined) onChange(key);
  }
  window.addEventListener("storage", receive);
  return () => window.removeEventListener("storage", receive);
}

/** Only a browser desk shares live track edits with other tabs. */
export function watchTrackStorage(key: string, refresh: () => void) {
  if (!browserTracks) return;
  return listenStorage((changed) => {
    if (changed === null || changed === key) refresh();
  });
}
