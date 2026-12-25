import type { Playlist, SourceFolder } from "./music";

// Older saved XML exports contain only playlist paths. Reconstruct their
// branches at the first occurrence, keeping loose playlists in between.
function inferFolders(lists: Playlist[]) {
  const outline: SourceFolder[] = [];
  let previous: string[] = [];
  lists.forEach(({ folder }, at) => {
    let shared = 0;
    while (shared < folder.length && previous[shared] === folder[shared])
      shared++;
    for (let depth = shared; depth < folder.length; depth++) {
      outline.push({
        at,
        depth,
        name: folder[depth],
        key: "restored-group-" + outline.length,
      });
    }
    previous = folder;
  });
  return outline;
}
type Item =
  | { kind: "branch"; depth: number; key: string; name: string; open: boolean }
  | { kind: "list"; depth: number; key: string; list: Playlist };

export function playlistRows(
  lists: Playlist[],
  outline: SourceFolder[] | undefined,
  folds: ReadonlyMap<string, boolean>,
): Item[] {
  const headings = outline?.length ? outline : inferFolders(lists);
  const out: Item[] = [];
  let closed = Infinity,
    n = 0;
  for (let i = 0; i <= lists.length; i++) {
    while (n < headings.length && headings[n].at <= i) {
      const { depth, key, name } = headings[n++];
      if (depth > closed) continue;
      const open = folds.get(key) ?? true;
      out.push({ kind: "branch", depth, key, name, open });
      closed = open ? Infinity : depth;
    }
    const list = lists[i];
    if (list && list.folder.length <= closed) {
      closed = Infinity;
      out.push({
        kind: "list",
        depth: list.folder.length,
        key: list.key,
        list,
      });
    }
  }
  return out;
}
/** The Beatport folder a playlist is in. Your own playlists have none. */
export const beatportFolder = ({ key, note }: Playlist) =>
  !key.startsWith("bp-rekordbox-")
    ? ""
    : note
      ? "From Rekordbox"
      : "Not cached yet";
/** Keys of the folders around a playlist, outermost first. */
export function parentFolders(
  lists: Playlist[],
  outline: SourceFolder[] | undefined,
  key: string,
) {
  const at = lists.findIndex((l) => l.key === key);
  if (at < 0) return [];
  const around: string[] = [];
  for (const folder of outline?.length ? outline : inferFolders(lists)) {
    if (folder.at > at) break;
    around.length = folder.depth;
    around.push(folder.key);
  }
  return around.slice(0, lists[at].folder.length);
}
