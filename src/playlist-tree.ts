import type { Playlist, SourceFolder } from "./music";

type Listed = { key: string; folder: string[] };
// Older saved XML exports and playlists from a room contain only playlist
// paths. Reconstruct their branches at the first occurrence, keeping loose
// playlists in between.
function inferFolders(lists: Listed[], owner = "restored-group") {
  const outline: SourceFolder[] = [];
  const seen = new Map<string, number>();
  let previous: string[] = [];
  lists.forEach(({ folder }, at) => {
    let shared = 0;
    while (shared < folder.length && previous[shared] === folder[shared])
      shared++;
    for (let depth = shared; depth < folder.length; depth++) {
      // Named by its path, so a folded one stays folded after an update.
      const path = JSON.stringify([owner, ...folder.slice(0, depth + 1)]);
      const nth = seen.get(path) ?? 0;
      seen.set(path, nth + 1);
      outline.push({ at, depth, name: folder[depth], key: path + nth });
    }
    previous = folder;
  });
  return outline;
}
type Branch = {
  kind: "branch";
  depth: number;
  key: string;
  name: string;
  open: boolean;
};
type Item<T> = Branch | { kind: "list"; depth: number; key: string; list: T };

export function playlistRows<T extends Listed>(
  lists: T[],
  outline: SourceFolder[] | undefined,
  folds: ReadonlyMap<string, boolean>,
  owner?: string,
  normal = true,
): Item<T>[] {
  const headings = outline?.length ? outline : inferFolders(lists, owner);
  const out: Item<T>[] = [];
  let closed = Infinity,
    n = 0;
  for (let i = 0; i <= lists.length; i++) {
    while (n < headings.length && headings[n].at <= i) {
      const { depth, key, name } = headings[n++];
      if (depth > closed) continue;
      const open = folds.get(key) ?? normal;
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
  lists: Listed[],
  outline: SourceFolder[] | undefined,
  key: string,
  owner?: string,
) {
  const at = lists.findIndex((l) => l.key === key);
  if (at < 0) return [];
  const around: string[] = [];
  for (const folder of outline?.length ? outline : inferFolders(lists, owner)) {
    if (folder.at > at) break;
    around.length = folder.depth;
    around.push(folder.key);
  }
  return around.slice(0, lists[at].folder.length);
}

/** With this many lists the search field stays on screen. Fewer fit. */
export const searchFrom = 13;
