import type { Library, Song } from "./api";
import { browserMusic } from "./browser-music.ts";
import { inCollection, onDevice } from "./playable-sources.ts";
import { indexFolders } from "./folder-tree.ts";
import { songLayout } from "./library-catalog.ts";
import { indexRecordings, recordingStats } from "./recording-copies.ts";

export const folder = (path: string) => path.replace(/[/\\][^/\\]+$/, "");

function pathsFor(local: Song[], roots?: string[]) {
  const added = browserMusic.selectaFiles
    ? local.flatMap(({ path }) => path.match(/^[^/]+(?=\/)/)?.[0] ?? [])
    : roots;
  return {
    treeFor: indexFolders(
      local,
      [...new Set(added)].filter((name) => name !== "Added files"),
    ),
    folders: [...new Set(local.map((t) => folder(t.path)))].sort(),
  };
}

type Structure = {
  copiesFor: ReturnType<typeof indexRecordings>;
  paths: ReturnType<typeof pathsFor>;
};

function buildTracks(
  { songs, demos, practice, catalog, recording_matches }: Library,
  previous?: Structure,
) {
  const roots = catalog?.beatport?.roots;
  const visible = songs.filter(inCollection);
  const copiesFor =
    previous?.copiesFor ?? indexRecordings(visible, recording_matches);
  const copies = copiesFor(visible);
  const stats = recordingStats(copies, catalog?.replaced);
  const rows = stats.rows(songs);
  const builtIn = new Set([...demos, ...(practice ?? [])]);
  const local = rows.filter((t) => !builtIn.has(t.id) && onDevice(t));
  const paths = previous?.paths ?? pathsFor(local, roots);
  return {
    songs,
    demos,
    practice,
    roots,
    builtIn,
    local,
    stats,
    rows,
    replaced: catalog?.replaced,
    copies,
    recording_matches,
    copiesFor,
    paths,
    tree: paths.treeFor(local),
    folders: paths.folders,
  };
}

// Playlist moves reuse the entire index. A play keeps only the structure,
// so older snapshots stay immutable and every view sees the new totals.
const trackIndexes = new WeakMap<object, ReturnType<typeof buildTracks>>();
export function tracksFor(lib: Library) {
  const key = songLayout(lib.songs);
  let cached = trackIndexes.get(key);
  if (
    cached &&
    (cached.demos !== lib.demos ||
      cached.practice !== lib.practice ||
      cached.recording_matches !== lib.recording_matches ||
      cached.replaced !== lib.catalog?.replaced ||
      cached.roots !== lib.catalog?.beatport?.roots)
  )
    cached = undefined;
  if (cached?.songs === lib.songs) return cached;
  const tracks = buildTracks(lib, cached);
  trackIndexes.set(key, tracks);
  return tracks;
}
