import { useState, useEffect, useSyncExternalStore, useMemo } from "react";
import type { Library, Song } from "./api";
import { LabMark, useLab } from "./labs";
import { tagKey } from "./local-tags";
import {
  catalogHints,
  scanSongs,
  measureEnergy,
  project,
  suggestMissing,
  waveformObservers,
  type Enrichment,
  generation,
} from "./enrichment-data";

type Rows = Map<string, Enrichment>;
let rows: Rows = new Map();
const listeners = new Set<() => void>();
let state = {
  progress: "Waiting for the library",
  storageError: false,
  model: "",
  running: false,
};
function report(change: Partial<typeof state>) {
  state = { ...state, ...change };
  for (const listener of listeners) listener();
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
const idle = () =>
  new Promise<void>((resolve) => {
    if (window.requestIdleCallback)
      window.requestIdleCallback(() => resolve(), { timeout: 250 });
    else window.setTimeout(resolve, 16);
  });

// Each row has its own transaction key. A new waveform must never cause the
// whole catalogue to be serialized again while a deck is running.
function openCache() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open("selecta-library-enrichment", 1);
    req.onupgradeneeded = () => req.result.createObjectStore("tracks");
    req.onsuccess = () => resolve(req.result);
    req.onerror = req.onblocked = () => reject();
  });
}
async function readRows() {
  const db = await openCache();
  try {
    return await new Promise<Rows>((resolve, reject) => {
      const tx = db.transaction("tracks");
      const store = tx.objectStore("tracks");
      const keys = store.getAllKeys(),
        values = store.getAll();
      tx.oncomplete = () => {
        const result: Rows = new Map();
        for (const [i, key] of keys.result.entries()) {
          const row = values.result[i];
          if (
            typeof key === "string" &&
            row?.version === generation &&
            row.fields &&
            typeof row.fields === "object"
          )
            result.set(key, row);
        }
        resolve(result);
      };
      tx.onabort = () => reject();
    });
  } finally {
    db.close();
  }
}
async function save(changes: Rows, obsolete: string[] = []) {
  if (!changes.size && !obsolete.length) return;
  try {
    const db = await openCache();
    try {
      const keys = [...obsolete, ...changes.keys()];
      for (let i = 0; i < keys.length; i += 128) {
        if (i) await idle();
        await new Promise<void>((resolve, reject) => {
          const tx = db.transaction("tracks", "readwrite");
          const store = tx.objectStore("tracks");
          for (const key of keys.slice(i, i + 128)) {
            // A new scan or waveform may have superseded this batch while idle.
            const row = changes.get(key);
            if (rows.get(key) !== row) continue;
            if (row) store.put(row, key);
            else store.delete(key);
          }
          tx.oncomplete = () => resolve();
          tx.onabort = () => reject();
        });
      }
    } finally {
      db.close();
    }
  } catch {
    report({ storageError: true });
  }
}
type PromptSession = {
  prompt: (text: string, options: { signal: AbortSignal }) => Promise<string>;
  destroy: () => void;
};
const model = (
  globalThis as typeof globalThis & {
    LanguageModel?: {
      availability: () => Promise<string>;
      create: (opts: { signal: AbortSignal }) => Promise<PromptSession>;
    };
  }
).LanguageModel;
let runModel: (() => void) | undefined;
let stopModel: AbortController | undefined;
async function infer(songs: Song[], signal: AbortSignal) {
  if (!model || state.running) return;
  report({ running: true, model: "Checking for an installed model…" });
  const ctrl = (stopModel = new AbortController());
  const cancel = () => ctrl.abort();
  signal.addEventListener("abort", cancel);
  let pending: Rows = new Map();
  let session: PromptSession | undefined;
  let reviewed = 0;
  try {
    if ((await model.availability()) !== "available") {
      report({ model: "No on-device model is installed." });
      return;
    }
    for (const song of songs) {
      if (ctrl.signal.aborted) break;
      const key = tagKey(song);
      const proposal = await suggestMissing(
        song,
        rows.get(key),
        async (text) => {
          await idle();
          ctrl.signal.throwIfAborted();
          session ??= await model.create({ signal: ctrl.signal });
          // Discard context between tracks to prevent cross-contaminating credits.
          try {
            return await session.prompt(text, { signal: ctrl.signal });
          } finally {
            session.destroy();
            session = undefined;
          }
        },
      );
      if (!proposal || ctrl.signal.aborted) continue;
      const energy = rows.get(key)?.fields.energy;
      if (energy) proposal.fields.energy = energy;
      rows.set(key, proposal);
      pending.set(key, proposal);
      reviewed++;
      report({
        model: reviewed.toLocaleString() + " tracks checked on this device",
      });
      if (pending.size >= 16) {
        await save(pending);
        pending = new Map();
      }
    }
    if (!reviewed) report({ model: "No missing credits to check." });
  } catch {
    report({
      model: ctrl.signal.aborted
        ? "Check stopped."
        : "The on-device model could not finish.",
    });
  } finally {
    await save(pending);
    signal.removeEventListener("abort", cancel);
    stopModel = undefined;
    report({ running: false });
  }
}

export function useEnrichment(lib: Library) {
  const enabled = useLab("enrichment");
  const [view, update] = useState<{ projected: WeakMap<Song, Song> }>();
  const songs = lib.songs,
    shelf = lib.catalog?.beatport;
  useEffect(() => {
    if (!enabled || !songs.length) return;
    const ctrl = new AbortController();
    const projected = new WeakMap<Song, Song>();
    const pending = new Map<string, Uint8Array>();
    const byId = new Map<string, Song>();
    let ready = false;
    let scheduled = false;
    function flush() {
      if (scheduled || !ready || !pending.size) return;
      scheduled = true;
      void idle().then(() => {
        scheduled = false;
        if (ctrl.signal.aborted) return;
        const additions: Rows = new Map();
        for (const [id, bins] of pending) {
          const song = byId.get(id);
          if (!song) continue;
          const key = tagKey(song);
          const next = measureEnergy(song, bins, rows.get(key));
          if (next) {
            rows.set(key, next);
            additions.set(key, next);
            projected.set(song, project(song, next));
          }
        }
        pending.clear();
        if (additions.size) {
          update({ projected });
          void save(additions);
        }
      });
    }
    function observe(id: string, bins: Uint8Array) {
      if (pending.size < 12) pending.set(id, bins);
      flush();
    }
    waveformObservers.add(observe);
    async function scan() {
      const previous = rows.size
        ? rows
        : await readRows().catch(() => {
            report({ storageError: true });
            return new Map<string, Enrichment>();
          });
      if (ctrl.signal.aborted) return;
      const next = await scanSongs(
        songs,
        catalogHints(shelf),
        previous,
        ctrl.signal,
        (done) =>
          report({
            progress:
              done.toLocaleString() +
              " / " +
              songs.length.toLocaleString() +
              " tracks checked",
          }),
        idle,
        (song, row) => {
          if (!song.remote) byId.set(song.id, song);
          if (row) projected.set(song, project(song, row));
        },
      );
      if (!next) return;
      rows = next;
      update({ projected });
      runModel = () => void infer(songs, ctrl.signal);
      report({
        progress:
          songs.length.toLocaleString() +
          " tracks checked · " +
          next.size.toLocaleString() +
          " with details",
      });
      const changes = new Map(
        [...next].filter(([k, v]) => previous.get(k) !== v),
      );
      void save(
        changes,
        [...previous.keys()].filter((k) => !next.has(k)),
      );
      ready = true;
      flush();
    }
    void scan().catch(() => {
      if (!ctrl.signal.aborted)
        report({ progress: "Library scan interrupted." });
    });
    return () => {
      ctrl.abort();
      waveformObservers.delete(observe);
      runModel = undefined;
    };
  }, [enabled, songs, shelf]);
  return useMemo(() => {
    if (!enabled || !view) return lib;
    return {
      ...lib,
      songs: lib.songs.map((song) => view.projected.get(song) ?? song),
    };
  }, [lib, view, enabled]);
}

export function EnrichmentSettings() {
  const status = useSyncExternalStore(subscribe, () => state);
  return (
    <>
      <p>{status.progress}</p>
      <p>
        Dates and styles come from local tags and linked catalogues. Energy is
        estimated as waveforms load. Use Review tags to check credits.
      </p>
      {status.storageError && (
        <p role="alert">Results are available for this session only.</p>
      )}
      {model && (
        <button
          disabled={!runModel && !status.running}
          onClick={() => (status.running ? stopModel?.abort() : runModel?.())}
        >
          {status.running
            ? "Stop checking"
            : "Check missing credits with an on-device model"}
        </button>
      )}
      {status.model && <p>{status.model}</p>}
    </>
  );
}
export function useFindings(song?: Song) {
  const enabled = useLab("enrichment");
  return enabled && song ? rows.get(tagKey(song)) : undefined;
}
export function Findings({ row }: { row: Enrichment }) {
  return (
    <details>
      <summary>
        <LabMark feature="enrichment" /> Suggested details · v{row.version} ·{" "}
        {new Date(row.generatedAt).toLocaleDateString()}
      </summary>
      {Object.entries(row.fields).map(([key, field]) => (
        <div key={key}>
          <strong>{key}</strong> {field.value} · {field.source}
          {field.review ? " · Review" : ""}
        </div>
      ))}
    </details>
  );
}
