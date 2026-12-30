import { profileDatabase } from "../../src/window-storage.ts";
import { database, savedTransaction } from "./profile-db.ts";

const STORE = "saved";
function keyFor(key: string) {
  return key === "settings" || key === "midi_pickup"
    ? profileDatabase(key)
    : key;
}
export function load<T>(key: string): Promise<T | undefined> {
  return savedTransaction(
    [keyFor(key)],
    "readonly",
    (_, [value]) => value as T | undefined,
  );
}

export async function keep(key: string, value: unknown) {
  const db = await database();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    tx.oncomplete = () => resolve();
    tx.onabort = () =>
      reject(tx.error ?? new Error("Could not save this browser's changes."));
    tx.objectStore(STORE).put(value, keyFor(key));
  });
}

// A request's "saved" messages precede its reply, but writes for an earlier
// request can still be pending. A failed save is cleared by a successful
// replacement for that same record, never by an unrelated command.
export class SaveBarrier {
  private latest = new Map<number, Promise<boolean>>();

  track(kind: number, write: Promise<void>) {
    const saved = write.then(
      () => true,
      () => false,
    );
    this.latest.set(kind, saved);
    return saved;
  }

  async wait() {
    const results = await Promise.all(this.latest.values());
    if (!results.every(Boolean))
      throw Error(
        "Could not save changes. Check browser storage and try again.",
      );
  }
}

type Fields = Record<string, unknown>;
type About = {
  by: Record<string, string>;
  seen: Record<string, string>;
  touched: string[];
  done: string[];
  told: { id: string; changed?: boolean }[];
  shown: string;
};
type Settings = Fields & { about?: About };
const encode = (v: Settings) => new TextEncoder().encode(JSON.stringify(v));
const decode = (bytes?: Uint8Array): Settings | undefined => {
  if (!bytes?.length) return {};
  try {
    const v = JSON.parse(new TextDecoder().decode(bytes));
    if (v && typeof v === "object" && !Array.isArray(v)) return v;
  } catch {
    // The desk reports the damaged file and imports the old settings.
  }
  return undefined;
};

export function withPickup(
  bytes?: Uint8Array,
  pickup?: { mode: string; overrides: unknown; curves?: unknown },
) {
  const settings = decode(bytes);
  if (!settings || settings.about || !pickup) return bytes ?? new Uint8Array();
  return encode({
    "pickup.mode": pickup.mode,
    "pickup.overrides": pickup.overrides,
    ...(pickup.curves ? { "pickup.curves": pickup.curves } : {}),
    ...settings,
  });
}

function changes(before: Fields, next: Fields) {
  return [...new Set([...Object.keys(before), ...Object.keys(next)])].filter(
    (key) => JSON.stringify(before[key]) !== JSON.stringify(next[key]),
  );
}

function copy<T>(
  target: Record<string, T>,
  next: Record<string, T>,
  keys: string[],
) {
  for (const k of keys) {
    if (Object.hasOwn(next, k))
      Object.defineProperty(target, k, {
        value: next[k],
        enumerable: true,
        configurable: true,
        writable: true,
      });
    else delete target[k];
  }
}

function defaultHistory(a: About) {
  // Older documents can lack individual history fields. Apply Rust's
  // per-field defaults without losing unrelated choices from another tab.
  if (!a.by || typeof a.by !== "object") a.by = {};
  if (!a.seen || typeof a.seen !== "object") a.seen = {};
  if (!Array.isArray(a.touched)) a.touched = [];
  if (!Array.isArray(a.done)) a.done = [];
  if (!Array.isArray(a.told)) a.told = [];
}

// Compare against this tab's last successful save. Apply just that delta to
// the latest file, including the choice marks and page visits for those keys.
export function mergeSettings(
  latest: Uint8Array | undefined,
  before: Uint8Array | undefined,
  next: Uint8Array,
): Uint8Array {
  const file = decode(latest),
    old = decode(before) ?? {},
    update = decode(next);
  if (!file?.about || !update?.about) return next;
  const a = file.about,
    b = old.about,
    c = update.about;
  defaultHistory(a);
  // A tab that opened a sparse profile materializes its previous master.
  // Its first save must not undo the choice already saved in another tab.
  const master = "master-dynamics-v1";
  const staleMaster =
    a.done.includes(master) &&
    !b?.done?.includes(master) &&
    (!old.output || c.done.includes(master));
  const keys = changes(old, update).filter(
    (k) => k !== "about" && !(staleMaster && k === "output"),
  );
  copy(file, update, keys);
  copy(a.by, c.by, [...keys, ...changes(b?.by ?? {}, c.by)]);
  copy(a.seen, c.seen, changes(b?.seen ?? {}, c.seen));
  a.touched = [...new Set([...a.touched, ...c.touched])];
  a.done = [...new Set([...a.done, ...c.done])];
  for (const notice of c.told) {
    const current = a.told.find((t) => t.id === notice.id);
    if (!current) a.told.push(notice);
    else if (notice.changed) current.changed = true;
  }
  if (b && b.shown !== c.shown) a.shown = c.shown;
  return encode(file);
}

export function settingsWriter(initial?: Uint8Array) {
  const key = keyFor("settings");
  let before = initial;
  let prior = Promise.resolve();
  return (next: Uint8Array) => {
    const write = prior.then(async () => {
      const db = await database();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE, "readwrite");
        const store = tx.objectStore(STORE);
        const read = store.get(key);
        read.onsuccess = () =>
          store.put(mergeSettings(read.result, before, next), key);
        tx.oncomplete = () => resolve();
        tx.onabort = () =>
          reject(tx.error ?? new Error("Could not save settings."));
      });
      before = next;
    });
    prior = write.catch(() => {});
    return write;
  };
}
