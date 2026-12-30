import { useEffect, useSyncExternalStore } from "react";
import { complain, listening, send, type Snapshot, type Take } from "./api";
import { profileDatabase } from "./window-storage";
import { browserTake } from "./end-request";
import {
  SessionLoads,
  type LoadLog,
  type SessionTracks,
  type HistoryCredit,
} from "./session-loads";
import { borrowedHistory } from "./friend-client";
import { readSets, subscribeSets, type Saved } from "./set-history";

type LogIndex = Omit<LoadLog, keyof SessionTracks> & { count: number };
const loads = new SessionLoads();
const logs = new Map<string, LogIndex>();
const listeners = new Set<() => void>();
let initial: Promise<void> | undefined;
let database: Promise<IDBDatabase> | undefined;
let saved: Saved[] = [];
let recorded: Take[] = [];
let snapshot: ReturnType<typeof historyIndex> | undefined;
let failed = false;
const getIndex = () => (snapshot ??= historyIndex());
function refresh() {
  snapshot = undefined;
  listeners.forEach((fn) => fn());
}
function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
function missing() {
  if (failed) return;
  failed = true;
  complain(
    "Couldn’t save session history. Your recordings are still available.",
  );
}
function databaseForProfile() {
  return (database ??= new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(profileDatabase("selecta-session-history"), 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore("index", { keyPath: "key" });
      req.result.createObjectStore("tracks");
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  }));
}
async function read<T>(store: string, key?: string) {
  const db = await databaseForProfile();
  return new Promise<T>((resolve, reject) => {
    const records = db.transaction(store).objectStore(store);
    const req: IDBRequest = key ? records.get(key) : records.getAll();
    req.onsuccess = () => resolve(req.result as T);
    req.onerror = () => reject(req.error);
  });
}
function setIndex() {
  try {
    saved = readSets();
  } catch {
    complain("Couldn’t read saved sets.");
  }
}
let loading: Promise<void> | undefined;
async function recordings() {
  if (!("__TAURI_INTERNALS__" in window)) return;
  return (loading ??= send<Take[]>("takes")
    .then((rows) => {
      recorded = rows.filter((r) => r.info.replay);
      refresh();
    })
    .catch(() => complain("Couldn’t check older recordings."))
    .finally(() => {
      loading = undefined;
    }));
}
function begin() {
  setIndex();
  subscribeSets(() => {
    setIndex();
    refresh();
  });
  void recordings();
  return read<LogIndex[]>("index")
    .then((rows) => {
      for (const row of rows) if (!logs.has(row.key)) logs.set(row.key, row);
      refresh();
    })
    .catch(missing);
}
export function useHistoryIndex(enabled: boolean) {
  const index = useSyncExternalStore(
    subscribe,
    enabled ? getIndex : () => undefined,
  );
  useEffect(() => {
    if (!enabled) return;
    if (!initial) initial = begin();
    else void recordings();
  }, [enabled]);
  return index;
}
export function historyIndex() {
  return { logs, saved, recorded, currentKey: loads.currentKey };
}
export async function loadSession(key: string): Promise<SessionTracks> {
  if (key === loads.currentKey) return loads.current ?? { ids: [] };
  const [ids, details] = await Promise.all([
    read<string[]>("tracks", key),
    read<SessionTracks["details"]>("tracks", "details:" + key),
  ]);
  return { ids: ids ?? [], details };
}

// Set suggestions only need the order of local loads. Do not replay takes,
// fetch recordings or pass room credits to the caller.
export async function recentLoads() {
  const index = await read<LogIndex[]>("index").catch(() => []);
  const past = index
    .filter((row) => row.key !== loads.currentKey && row.count >= 2)
    .sort((a, b) => b.started - a.started)
    .slice(0, 100);
  const sessions = await Promise.all(
    past.map(async ({ key, started }) => {
      const ids = await read<string[]>("tracks", key).catch(() => []);
      return { started, ids: Array.isArray(ids) ? ids.slice(-500) : [] };
    }),
  );
  const saved = new Set(past.flatMap((row) => row.takes));
  for (const row of readSets())
    if (
      row.mode !== "Review" &&
      row.started &&
      row.tracks &&
      !saved.has(row.name)
    )
      sessions.push({ started: row.started, ids: row.tracks.slice(-500) });
  return sessions;
}

function save(row: LoadLog) {
  const { ids, details, ...meta } = row;
  const index = { ...meta, count: ids.length };
  logs.set(row.key, index);
  refresh();
  void databaseForProfile()
    .then((db) => {
      const tx = db.transaction(["index", "tracks"], "readwrite");
      tx.onabort = missing;
      tx.objectStore("index").put(index);
      tx.objectStore("tracks").put(ids, row.key);
      if (details) tx.objectStore("tracks").put(details, "details:" + row.key);
    })
    .catch(missing);
}

function deckCredit(s: Snapshot, i: number): HistoryCredit | undefined {
  const deck = s.view.board.decks[i];
  const borrowed = borrowedHistory(deck.id);
  if (borrowed) return borrowed;
  const group = s.room?.group;
  const card = group?.decks[i] ?? s.room?.arriving?.[i];
  if (!card || card.id !== deck.id) return;
  const role = deck.owner ?? card.source;
  const dj = group?.people.find((p) => p.role === role)?.name;
  return {
    title: card.title,
    artist: card.artist,
    key: card.key,
    frames: card.frames,
    masked: card.masked,
    bpm: deck.no_tempo ? undefined : deck.marks.bpm,
    dj,
  };
}

export function observeHistory(s: Snapshot) {
  if (s.review || listening(s)) return;
  browserTake?.sample(s);
  const row = loads.observe(
    s.view.board.decks,
    s.room?.role ?? "solo",
    s.recordings?.active ?? undefined,
    (i) => deckCredit(s, i),
  );
  if (row) save(row);
}

export function endHistory(s: Snapshot) {
  loads.finish(s.view.board.decks, s.recordings?.active ?? undefined);
  refresh();
}
