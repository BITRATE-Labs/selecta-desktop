import type { Song } from "./api";
import type { CoverRequest } from "./cover-cache.ts";
import { libraryFile } from "./playable-sources.ts";

export type CoverStats = {
  files: number;
  checked: number;
  embedded: number;
  matched: number;
  unreadable: number;
};
const publicCopy = (s: Song) =>
  !s.privateTrack && !s.privateList && !s.inheritedLock && !s.lockReason;
export function canReadPicture(s: Song) {
  return libraryFile(s) && !!s.path;
}

// Metadata written on a different edition is not enough. Only reuse artwork
// for a verified copy, or another track on the same named and dated release.
function release(song: Song) {
  const meta = song.meta;
  if (!meta) return;
  const clean = (s?: string) => s?.trim().normalize().toLowerCase() || "";
  const album = clean(meta.Album),
    label = clean(meta.Label),
    year = clean(meta.Year);
  if (
    !album ||
    !label ||
    !/^(?:19|20)\d\d$/.test(year) ||
    /^(?:unknown|single|various|untitled|n\/a|-)$/.test(album)
  )
    return;
  return JSON.stringify([album, label, year]);
}

function albumCovers(
  files: Song[],
  found: ReadonlyMap<string, boolean>,
  eligible: Set<string>,
) {
  const fallback = new Map<string, string>();
  const albums = new Map<string, string>();

  for (const s of files) {
    if (!publicCopy(s) || !canReadPicture(s)) continue;
    eligible.add(s.id);
    if (!found.get(s.id)) continue;
    const album = release(s);
    if (album && !albums.has(album)) albums.set(album, s.id);
  }
  for (const s of files) {
    if (!eligible.has(s.id) || found.get(s.id) !== false) continue;
    const album = release(s);
    const cover = album && albums.get(album);
    if (cover) fallback.set(s.id, cover);
  }
  return fallback;
}

export function artworkCopies(
  files: Song[],
  found: ReadonlyMap<string, boolean>,
  pairs: readonly [string, string][],
) {
  const eligible = new Set<string>();
  const fallback = albumCovers(files, found, eligible);
  for (const [a, b] of pairs) {
    if (!eligible.has(a) || !eligible.has(b)) continue;
    if (found.get(a) === false && found.get(b)) fallback.set(a, b);
    if (found.get(b) === false && found.get(a)) fallback.set(b, a);
  }
  return fallback;
}

// Recheck only established pairs when a library changes. This also runs while
// background reads are paused, so a stale match can't outlive its permissions.
export function retainCoverMatches(
  prior: Map<string, string>,
  songs: Song[],
  pairs: readonly [string, string][],
) {
  if (!prior.size) return prior;
  const involved = new Map<string, boolean>();
  for (const [id, source] of prior) {
    involved.set(id, false);
    involved.set(source, true);
  }
  const rows = songs.filter((s) => involved.has(s.id));
  const valid = artworkCopies(rows, involved, pairs);
  for (const [id, source] of valid) {
    if (prior.get(id) !== source) valid.delete(id);
  }
  return valid.size === prior.size ? prior : valid;
}

type Work = {
  request: (id: string) => CoverRequest;
  known: (req: CoverRequest) => boolean | undefined;
  linked?: (req: CoverRequest) => boolean;
  load: (req: CoverRequest) => Promise<string | null>;
  wait: () => Promise<void>;
  progress: (stats: CoverStats) => void;
};

async function readCover(work: Work, req: CoverRequest, signal: AbortSignal) {
  await work.wait();
  if (signal.aborted) return;
  try {
    return !!(await work.load(req));
  } catch {
    return undefined;
  }
}

export async function scanCovers(
  songs: Song[],
  pairs: readonly [string, string][],
  signal: AbortSignal,
  work: Work,
) {
  const files = songs.filter(canReadPicture);
  const result: CoverStats = {
    files: files.length,
    checked: 0,
    embedded: 0,
    matched: 0,
    unreadable: 0,
  };
  const found = new Map<string, boolean>();
  const queued: CoverRequest[] = [];
  function count(req: CoverRequest, has: boolean) {
    found.set(req.id, has);
    if (!has) return;
    if (work.linked?.(req)) result.matched++;
    else result.embedded++;
  }
  for (const song of files) {
    const req = work.request(song.id),
      value = work.known(req);
    if (value === undefined) queued.push(req);
    else count(req, value);
  }
  result.checked = found.size;
  work.progress({ ...result });
  for (const req of queued) {
    if (signal.aborted) return;
    const loaded = await readCover(work, req, signal);
    if (signal.aborted) return;
    if (loaded === undefined) result.unreadable++;
    else count(req, loaded);
    if (++result.checked % 32 === 0) work.progress({ ...result });
  }
  if (signal.aborted) return;
  const fallback = artworkCopies(files, found, pairs);
  result.matched += fallback.size;
  work.progress(result);
  return { result, fallback };
}
