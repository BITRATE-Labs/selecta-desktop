// Load this module before the desk. Some desk modules read their preferences
// on import, so both the profile seed and any pending desktop track snapshot
// must be installed first. Keep this module free of storage reads on import.
import spec from "./profile-storage.json" with { type: "json" };

const utf8 = new TextEncoder();
const tooLarge = "Too much saved data to transfer between profiles.";

function driverName(driver: string) {
  return (
    driver.length <= spec.maxDriverBytes &&
    !!driver.trim() &&
    utf8.encode(driver).length <= spec.maxDriverBytes &&
    [...driver].every((c) => c.charCodeAt(0) >= 32 && c.charCodeAt(0) !== 127)
  );
}

function profileKey(key: string, playlists: boolean) {
  return (
    spec.always.includes(key) ||
    (playlists && spec.playlists.includes(key)) ||
    (key.startsWith(spec.outputPrefix) &&
      driverName(key.slice(spec.outputPrefix.length)))
  );
}

// Browser profiles address these keys directly in their common storage.
// Hiding a track is a personal browsing preference, so it stays independent.
export function isTrackStorageKey(key: string): boolean {
  if (spec.tracks.includes(key)) return true;
  return (
    key.startsWith(spec.phrasePrefix) &&
    /^[a-f0-9]{64}$/i.test(key.slice(spec.phrasePrefix.length))
  );
}

type Snapshot = Record<string, string>;
type AcceptKey = (key: string) => boolean;

function validate(seed: Snapshot, allowed: AcceptKey) {
  if (
    !seed ||
    typeof seed !== "object" ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(seed))
  )
    throw Error("Invalid profile preferences.");
  const keys = Reflect.ownKeys(seed);
  if (keys.length > spec.maxEntries) throw Error(tooLarge);
  let length = 0;
  for (const key of keys) {
    const entry = Object.getOwnPropertyDescriptor(seed, key);
    if (
      typeof key !== "string" ||
      !allowed(key) ||
      !entry?.enumerable ||
      typeof entry.value !== "string"
    )
      throw Error("Unsupported profile preference.");
    // Bound the input before allocating the serialized copy.
    length += key.length + entry.value.length;
    if (length > spec.maxBytes) throw Error(tooLarge);
  }
  if (utf8.encode(JSON.stringify(seed)).length > spec.maxBytes)
    throw Error(tooLarge);
}

// The browser adapter filters a shared origin. Ask for its key list once
// instead of making it rescan every profile for every entry.
function storageKeys(store: Storage & { keys?(): string[] }) {
  return typeof store.keys === "function"
    ? store.keys()
    : Array.from({ length: store.length }, (_, i) => store.key(i));
}

function snapshot(storage: Storage, allowed: AcceptKey): Snapshot {
  const seed: Snapshot = {};
  for (const key of storageKeys(storage)) {
    if (!key || !allowed(key)) continue;
    const value = storage.getItem(key);
    if (value !== null) seed[key] = value;
  }
  validate(seed, allowed);
  return seed;
}

/** Check the selected copy scope before saving a seed for a later launch. */
export function validateProfileStorage(
  seed: Snapshot,
  playlists: boolean,
): void {
  validate(seed, (key) => profileKey(key, playlists));
}

/** Duplicate the current profile, optionally retaining playlist panes and pins.
 * Track edits always travel separately, including for a fresh profile. */
export function profileStorage(storage: Storage, playlists: boolean): Snapshot {
  return snapshot(storage, (key) => profileKey(key, playlists));
}

/** Export before a desktop profile switch. A read failure must abort the
 * switch. An empty snapshot means the last shared edit was removed. */
export function trackStorage(storage: Storage): Snapshot {
  return snapshot(storage, isTrackStorageKey);
}

type Edit = { key: string; before: string | null; after: string | null };

function write(storage: Storage, key: string, value: string | null) {
  if (value === null) storage.removeItem(key);
  else storage.setItem(key, value);
}

function apply(storage: Storage, changes: Edit[]) {
  let committed = 0;
  try {
    for (const { key, after } of changes) {
      write(storage, key, after);
      committed++;
    }
  } catch (error) {
    // Web Storage applies each key atomically. Reverse successful writes
    // in order so restoring an earlier key never needs extra quota.
    while (committed > 0) {
      const { key, before } = changes[--committed];
      write(storage, key, before);
    }
    throw error;
  }
}

/** Initialize only a new profile. Retrying after a crash is safe when the
 * same values are already present. A conflicting edit stops the import. */
export function installProfileStorage(storage: Storage, seed: Snapshot): void {
  validateProfileStorage(seed, true);
  const changes: Edit[] = [];
  for (const [key, after] of Object.entries(seed)) {
    const before = storage.getItem(key);
    if (before === after) continue;
    if (before !== null)
      throw Error("This profile already has different window preferences.");
    changes.push({ key, before, after });
  }
  apply(storage, changes);
}

/** Replace the desktop window's shared subset before loading the desk.
 * Skip this call on a normal reopen with no pending handoff. */
export function installTrackStorage(storage: Storage, tracks: Snapshot): void {
  validate(tracks, isTrackStorageKey);
  const keys = new Set(Object.keys(tracks));
  for (const key of storageKeys(storage))
    if (key && isTrackStorageKey(key)) keys.add(key);
  const release: Edit[] = [];
  const grow: Edit[] = [];
  for (const key of keys) {
    const before = storage.getItem(key);
    const after = Object.hasOwn(tracks, key) ? tracks[key] : null;
    if (before === after) continue;
    const changes =
      after === null || (before !== null && after.length <= before.length)
        ? release
        : grow;
    changes.push({ key, before, after });
  }
  apply(storage, [...release, ...grow]);
}

const writers = new Set<() => void>();
/** Register a pending window save. Return its cleanup from the owning effect. */
export function onProfileStorageFlush(write: () => void) {
  writers.add(write);
  return () => {
    writers.delete(write);
  };
}

/** Call after settingsSaved() and before taking a copy of the current window. */
export function flushProfileStorage(): void {
  for (const write of writers) write();
}
