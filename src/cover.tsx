import { useEffect, useState, useSyncExternalStore } from "react";
import { send } from "./api";
import { rowSource, sourceEpoch, linkedJacket } from "./rekordbox";
import {
  coverReader,
  pictureStore,
  imageKey,
  type CoverRequest,
} from "./cover-cache";
import {
  scanCovers,
  retainCoverMatches,
  type CoverStats,
} from "./artwork-scan";
import type { Library } from "./api";

function request(
  id: string,
  size: CoverRequest["size"] = "list",
): CoverRequest {
  const linked = linkedJacket(id);
  if (rowSource(id)) {
    try {
      return { id, size, epoch: sourceEpoch(id), linked };
    } catch {
      /* A detached source can't supply a cover. */
    }
  }
  return { id, size, linked };
}

const covers = coverReader(
  (req) => send<string | null>("cover", req),
  "__TAURI_INTERNALS__" in window ? pictureStore() : undefined,
);

let fallback = new Map<string, string>();
const listeners = new Set<() => void>();
function watch(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
function publish(map: Map<string, string>) {
  if (map === fallback) return;
  if (map.size === fallback.size) {
    let same = true;
    for (const [id, source] of map)
      if (source !== fallback.get(id)) {
        same = false;
        break;
      }
    if (same) return;
  }
  fallback = map;
  for (const fn of listeners) fn();
}
const waiting: (() => Promise<void>)[] = [];
let busy = 0;
function next() {
  const job = busy < 2 && waiting.shift();
  if (!job) return;
  busy++;
  void job().finally(() => {
    busy--;
    next();
  });
}

export function validateCoverMatches(
  songs: Library["songs"],
  pairs: Library["recording_matches"],
) {
  if (fallback.size) publish(retainCoverMatches(fallback, songs, pairs ?? []));
}
export async function checkCovers(
  lib: Pick<Library, "songs" | "recording_matches">,
  signal: AbortSignal,
  canRun: () => boolean,
  progress: (stats: CoverStats) => void,
) {
  await covers.warm;
  if (signal.aborted) return;
  const scan = await scanCovers(
    lib.songs,
    lib.recording_matches ?? [],
    signal,
    {
      request,
      known: covers.known,
      linked: covers.linked,
      load: covers.load,
      progress,
      async wait() {
        // Visible rows and a deck load outrank backfill.
        do {
          await new Promise((resolve) =>
            setTimeout(resolve, canRun() ? 65 : 1000),
          );
        } while (!signal.aborted && (busy || !canRun()));
      },
    },
  );
  if (scan && !signal.aborted) {
    publish(scan.fallback);
    return scan.result;
  }
}

function usePicture(id: string, size: CoverRequest["size"], skip = false) {
  const match = useSyncExternalStore(watch, () => fallback.get(id));
  const target = match ?? id;
  const params = request(target, size),
    key = imageKey(params);
  const [image, show] = useState<{ key: string; url: string | null }>();
  const { epoch, linked } = params;
  const row = linked?.id,
    edition = linked?.epoch;
  useEffect(() => {
    if (skip) return;
    let current = true;
    const job = async () => {
      if (!current) return;
      try {
        const url = await covers.load({
          id: target,
          size,
          epoch,
          linked:
            row && edition !== undefined
              ? { id: row, epoch: edition }
              : undefined,
        });
        if (current) show({ key, url });
      } catch {
        /* A later mount can retry a temporary read error. */
      }
    };
    const timer =
      size === "list"
        ? setTimeout(() => {
            waiting.push(job);
            next();
          }, 150)
        : undefined;
    if (size === "deck") void job();
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [target, epoch, size, key, skip, row, edition]);
  if (skip) return null;
  if (image?.key === key) return image.url;
  // The browser's small picture is here before the deck's own.
  return (
    covers.peek(params) ??
    (size === "deck" ? covers.peek(request(target, "list")) : undefined)
  );
}

export function Cover({ id }: { id: string }) {
  const url = usePicture(id, "deck");
  return url ? (
    <img
      className="deckCover"
      src={url}
      alt=""
      draggable={false}
      decoding="async"
    />
  ) : null;
}
export function Sleeve({ id, skip }: { id: string; skip?: boolean }) {
  const url = usePicture(id, "list", skip);
  return url ? (
    <img
      className="sleeve"
      src={url}
      alt=""
      draggable={false}
      decoding="async"
    />
  ) : (
    <i className="sleeve" />
  );
}
