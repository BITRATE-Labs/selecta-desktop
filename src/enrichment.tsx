import { withCredit } from "./display-credits";
import {
  useRef,
  useEffect,
  useLayoutEffect,
  useSyncExternalStore,
  useMemo,
} from "react";
import {
  roomTrack,
  type Deck,
  type Library,
  type RoomCard,
  type Song,
  type Snapshot,
} from "./api";
import { mayFinishArtwork, mayScan } from "./activity";
import { checkCredits } from "./credit-checks";
import { checkCovers, validateCoverMatches } from "./cover";
import type { CoverStats } from "./artwork-scan";
import { countTrack, emptyHealth, type LibraryHealth } from "./library-health";
import { libraryReport } from "./library-report";
import { libraryReporter } from "./analytics-runtime";
import {
  buildKnownArtists,
  creditGaps,
  type KnownArtists,
} from "./metadata-cleanup";
import { useSetting } from "./settings-store";
import { tagKey } from "./local-tags";
import { listingIndex, savedListings, type Listing } from "./beatport-listings";
import {
  catalogHints,
  cleanNames,
  savedNames,
  scanSongs,
  measureEnergy,
  project,
  waveformObservers,
  type Enrichment,
  generation,
} from "./enrichment-data";

type Rows = Map<string, Enrichment>;
// Everything known about the tracks, by track. A row, a deck and a reloaded
// library all take the shown title and artist from here as they are drawn.
let known = {
  rows: new Map() as Rows,
  listings: new Map<string, Listing[]>(),
};
const watchers = new Set<() => void>();
function show(change: Partial<typeof known> = {}) {
  known = { ...known, ...change };
  for (const watcher of watchers) watcher();
}
function watch(watcher: () => void) {
  watchers.add(watcher);
  return () => {
    watchers.delete(watcher);
  };
}
const listeners = new Set<() => void>();
let state = {
  progress: "Waiting for the library",
  storageError: false,
  health: undefined as LibraryHealth | undefined,
  artwork: undefined as CoverStats | undefined,
  paused: false,
  checkFailed: false,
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
      window.requestIdleCallback(() => resolve(), { timeout: 50 });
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
            [2, 3, generation].includes(row?.version) &&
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
            if (known.rows.get(key) !== row) continue;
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
let opening: Promise<void> | undefined;
/** The first library waits for this, so no track starts with its old name. */
export function openKnownTracks() {
  return (opening ??= readRows().then(
    (rows) => show({ rows }),
    () => report({ storageError: true }),
  ));
}

type Bindings = NonNullable<Library["catalog"]>["native_ids"];
const cleaned = new WeakMap<Song, ReturnType<typeof cleanNames>>();
/** Tracks with their shown credits, tags and listings. One without an answer
 * yet, as after a download or with a new title, is cleaned at once. */
function withKnown(
  songs: Song[],
  { rows, listings }: typeof known,
  bindings: Bindings,
) {
  let artists: KnownArtists | undefined;
  function clean(song: Song) {
    let names = cleaned.get(song);
    if (!names) {
      if (!artists) buildKnownArtists(songs, (artists = new Map()));
      cleaned.set(song, (names = cleanNames(song, artists)));
    }
    return names;
  }
  // A linked row becomes a file of its own when it is first played.
  const linked = new Map<string, string>();
  for (const key in bindings) linked.set(bindings[key].id, key);
  return songs.map((song) => {
    const key = tagKey(song);
    const from = linked.get(song.id);
    const row =
      rows.get(key) ??
      (from ? rows.get(JSON.stringify([from, song.path])) : undefined);
    const view = project(song, row, () => clean(song));
    const beatportListings = listings.get(key);
    return beatportListings ? { ...view, beatportListings } : view;
  });
}

/** A deck's track from its room or recording card, by the name it has here. */
export function cardTrack(card: RoomCard, deck: Deck) {
  const song = roomTrack(card, deck);
  if (card.masked) return song;
  const saved = savedNames(known.rows.get(card.id), (credits) => {
    const [title, artist] = JSON.parse(credits);
    return title === card.title && artist === card.artist;
  });
  const clean = cleanNames({ ...song, remote: undefined });
  return withCredit(
    song,
    saved?.title ?? clean.title,
    saved?.artist ?? clean.artist,
    saved?.versionLabel,
  );
}

async function review(
  songs: Song[],
  signal: AbortSignal,
  ready: () => boolean,
  health: LibraryHealth,
) {
  let batch: Rows = new Map();
  let dirty = false;
  await checkCredits(songs, signal, {
    ready,
    current: (key) => known.rows.get(key),
    wait: (busy) =>
      busy ? new Promise<void>((resolve) => setTimeout(resolve, 1000)) : idle(),
    accept(song, key, row) {
      const old = project(song, known.rows.get(key));
      known.rows.set(key, row);
      batch.set(key, row);
      health.model_checked++;
      if (row.model?.versionLabel) {
        const before = emptyHealth(),
          after = emptyHealth();
        countTrack(before, song, old, false);
        countTrack(after, song, project(song, row), true);
        health.versions_labeled +=
          after.versions_labeled - before.versions_labeled;
        dirty = true;
      }
    },
    async persist() {
      if (!signal.aborted) {
        if (dirty) show();
        report({ health: { ...health } });
      }
      dirty = false;
      await save(batch);
      batch = new Map();
    },
  });
}

function needsReview(song: Song, row?: Enrichment) {
  const gaps = creditGaps(song);
  return (
    gaps.artist ||
    gaps.title ||
    row?.fields.title?.review ||
    row?.fields.artist?.review
  );
}

export function useEnrichment(lib: Library, snapshot?: Snapshot) {
  const latest = useRef(snapshot);
  useEffect(() => {
    latest.current = snapshot;
  }, [snapshot]);
  const paused = !!snapshot?.library_paused;
  const pairs = lib.recording_matches;
  const enabled = useSetting("labs.enrichment");
  const current = useSyncExternalStore(watch, () => known);
  const songs = lib.songs,
    shelf = lib.catalog?.beatport,
    references = lib.catalog?.playlist_references;
  useLayoutEffect(() => {
    validateCoverMatches(enabled ? songs : [], pairs);
  }, [enabled, songs, pairs]);
  useEffect(() => {
    if (!enabled || !songs.length) {
      report({
        progress: "Waiting for the library",
        health: undefined,
        artwork: undefined,
        paused: false,
        checkFailed: false,
      });
      return;
    }
    report({ paused });
    if (paused) return;
    const sendReport = libraryReporter();
    const readyForMore = () => mayScan(latest.current);
    const health = emptyHealth();
    let artwork: CoverStats | undefined;
    const share = () => {
      if (artwork) sendReport?.(libraryReport(health, artwork, generation));
    };
    let timer: number | undefined;
    const ctrl = new AbortController();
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
          const next = measureEnergy(song, bins, known.rows.get(key));
          if (next) {
            known.rows.set(key, next);
            additions.set(key, next);
          }
        }
        pending.clear();
        if (additions.size) {
          show();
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
      await openKnownTracks();
      if (ctrl.signal.aborted) return;
      const previous = known.rows;
      const listings = new Map(known.listings);
      const findListings = listingIndex(
        savedListings(shelf, references, songs),
        shelf,
      );
      let matched = 0;
      const first: Song[] = [],
        rest: Song[] = [];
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
          const entries = findListings(song);
          if (entries.length === 1) matched++;
          if (entries.length) listings.set(tagKey(song), entries);
          else listings.delete(tagKey(song));
          countTrack(health, song, project(song, row), !!row?.model);
          if (!row?.model) {
            (needsReview(song, row) ? first : rest).push(song);
          }
        },
      );
      if (!next) return;
      show({ rows: next, listings });
      report({
        progress: matched ? matched.toLocaleString() + " Beatport matches" : "",
        health: { ...health },
        artwork: undefined,
        checkFailed: false,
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
      const failed = () => {
        if (!ctrl.signal.aborted) report({ checkFailed: true });
      };
      timer = window.setTimeout(share, 30000);
      void checkCovers(
        { songs, recording_matches: pairs },
        ctrl.signal,
        () => mayFinishArtwork(latest.current),
        (value) => {
          artwork = value;
          report({ artwork });
        },
      )
        .then((result) => {
          if (result && !ctrl.signal.aborted) {
            clearTimeout(timer);
            share();
          }
        })
        .catch(failed);
      void review(first.concat(rest), ctrl.signal, readyForMore, health).catch(
        failed,
      );
    }
    void scan().catch(() => {
      if (!ctrl.signal.aborted) report({ progress: "Scan stopped" });
    });
    return () => {
      ctrl.abort();
      waveformObservers.delete(observe);
      clearTimeout(timer);
    };
  }, [enabled, paused, songs, shelf, references, pairs]);
  const bindings = lib.catalog?.native_ids;
  const projected = useMemo(
    () => (enabled ? withKnown(songs, current, bindings) : songs),
    [songs, current, bindings, enabled],
  );
  return useMemo(
    () => (projected === lib.songs ? lib : { ...lib, songs: projected }),
    [lib, projected],
  );
}

export function EnrichmentSettings() {
  const status = useSyncExternalStore(subscribe, () => state);
  const { health, artwork } = status;
  const fmt = (n: number) => n.toLocaleString();
  const remaining = artwork
    ? artwork.checked - artwork.embedded - artwork.matched - artwork.unreadable
    : 0;
  return (
    <div className="libraryCoverage" data-id="library-coverage">
      {status.paused && <small>Library checks paused</small>}
      {health && health.tracks > 0 ? (
        <details>
          <summary>
            Titles and artists · {fmt(health.credits_cleaned)} of{" "}
            {fmt(health.tracks)} adjusted
          </summary>
          <dl>
            <dt>Missing artist</dt>
            <dd>
              {fmt(health.artist_missing_before)} →{" "}
              {fmt(health.artist_missing_after)}
            </dd>
            <dt>Artist repeated in title</dt>
            <dd>
              {fmt(health.artist_repeated_before)} →{" "}
              {fmt(health.artist_repeated_after)}
            </dd>
            <dt>Named mixes</dt>
            <dd>{fmt(health.versions_labeled)}</dd>
            <dt>Original or extended mixes</dt>
            <dd>{fmt(health.plain_mixes_hidden)}</dd>
            {health.model_checked > 0 && (
              <>
                <dt>On-device reviews</dt>
                <dd>{fmt(health.model_checked)}</dd>
              </>
            )}
          </dl>
          {status.progress && <small>{status.progress}</small>}
        </details>
      ) : (
        <small>{status.progress}</small>
      )}
      {!!artwork?.files && (
        <details>
          <summary>
            Cover art · {fmt(artwork.embedded + artwork.matched)} of{" "}
            {fmt(artwork.files)}
          </summary>
          <dl>
            <dt>Embedded</dt>
            <dd>{fmt(artwork.embedded)}</dd>
            <dt>Linked and matched artwork</dt>
            <dd>{fmt(artwork.matched)}</dd>
            <dt>Missing</dt>
            <dd>{fmt(remaining)}</dd>
            {artwork.unreadable > 0 && (
              <>
                <dt>Couldn’t read</dt>
                <dd>{fmt(artwork.unreadable)}</dd>
              </>
            )}
            {artwork.checked < artwork.files && (
              <>
                <dt>Waiting to check</dt>
                <dd>{fmt(artwork.files - artwork.checked)}</dd>
              </>
            )}
          </dl>
        </details>
      )}
      {status.storageError && <small role="alert">Couldn’t save results</small>}
      {status.checkFailed && (
        <small role="alert">Some checks couldn’t finish</small>
      )}
    </div>
  );
}
export function useFindings(song?: Song) {
  const enabled = useSetting("labs.enrichment");
  return enabled && song ? known.rows.get(tagKey(song)) : undefined;
}
export function Findings({ row }: { row: Enrichment }) {
  return (
    <details>
      <summary>Suggested details</summary>
      {Object.entries(row.fields).map(([key, field]) => (
        <div key={key}>
          <strong>{key}</strong> {field.value} · {field.source}
          {field.review ? " · Review" : ""}
        </div>
      ))}
    </details>
  );
}
