import type { Song } from "./api";

/** One of the DJ's own music folders, or a folder inside it. */
export type Folder = {
  /** Its path, which is also the pane's source. */
  key: string;
  name: string;
  /** Set when another added folder has the same name. */
  place?: string;
  folders: Folder[];
};
type Node = { name: string; inside: Map<string, Node> };

// Libraries write one folder with either slash and in any case.
const normal = (path: string) => path.replaceAll("/", "\\").replace(/\\+$/, "");
const plain = (path: string) => normal(path).toLowerCase();
const parent = (path: string) =>
  path.slice(0, Math.max(0, path.lastIndexOf("\\")));
const compareNames = new Intl.Collator(undefined, { numeric: true }).compare;
const byName = (a: { name: string }, b: { name: string }) =>
  compareNames(a.name, b.name);

function branch({ name, inside }: Node, key: string): Folder {
  const folders = [...inside.values()]
    .map((node) => branch(node, key + "\\" + node.name))
    .sort(byName);
  return { key, name, folders };
}

// Only roots with the same name need a parent label. Use the full path
// when even the parent names match, such as on two different drives.
function distinguishRoots(folders: Folder[]) {
  const names = new Map<string, Folder[]>();
  for (const folder of folders) {
    const name = folder.name.toLowerCase();
    const group = names.get(name);
    if (group) group.push(folder);
    else names.set(name, [folder]);
  }
  for (const group of names.values()) {
    if (group.length < 2) continue;
    const parents = new Map<string, Folder>();
    for (const folder of group) {
      const path = parent(folder.key);
      const near = path.slice(path.lastIndexOf("\\") + 1);
      const key = near.toLowerCase();
      const first = parents.get(key);
      if (first) {
        first.place = parent(first.key);
        folder.place = path;
      } else {
        parents.set(key, folder);
        folder.place = near;
      }
    }
  }
}

/**
 * The folders the DJ added, with what is inside them. `pick` also answers for
 * any other folder that has tracks, so a pane saved on one still shows it.
 */
export function folderTree(songs: Song[], added: string[]) {
  return indexFolders(songs, added)(songs);
}

export function indexFolders(songs: Song[], added: string[]) {
  const dirs = new Map<string, { path: string; indices: number[] }>();
  for (const [index, song] of songs.entries()) {
    const path = normal(song.path.replace(/[/\\][^/\\]+$/, ""));
    const key = path.toLowerCase();
    const dir = dirs.get(key);
    if (dir) dir.indices.push(index);
    else dirs.set(key, { path, indices: [index] });
  }
  const roots = new Map(
    added.map((path): [string, { path: string; node: Node }] => {
      const spelled = normal(path);
      const name = spelled.slice(spelled.lastIndexOf("\\") + 1);
      return [
        spelled.toLowerCase(),
        { path: spelled, node: { name, inside: new Map() } },
      ];
    }),
  );
  const above = (key: string, self: boolean) => {
    let at = self ? key : parent(key);
    while (at && !roots.has(at)) at = parent(at);
    return at;
  };
  // One added inside another is already in that branch.
  for (const key of roots.keys()) if (above(key, false)) roots.delete(key);
  for (const [key, { path }] of dirs) {
    const top = above(key, true);
    if (!top) continue;
    let { node } = roots.get(top)!;
    for (const name of path.split("\\").slice(top.split("\\").length)) {
      if (!name) continue;
      const id = name.toLowerCase();
      const next = node.inside.get(id) ?? { name, inside: new Map() };
      // The same spelling every time, whichever track comes first.
      if (name < next.name) next.name = name;
      node.inside.set(id, next);
      node = next;
    }
  }
  const folders = [...roots.values()].map(({ path, node }) =>
    branch(node, path),
  );
  distinguishRoots(folders);
  folders.sort(
    (a, b) => byName(a, b) || (a.place ?? "").localeCompare(b.place ?? ""),
  );
  const under = (source: string) => {
    const key = plain(source);
    return [...dirs].filter(([d]) => d === key || d.startsWith(key + "\\"));
  };
  return (rows: Song[]) => ({
    folders,
    has: (source: string) =>
      roots.has(plain(source)) || under(source).length > 0,
    pick: (source: string) =>
      under(source).flatMap(([, dir]) => dir.indices.map((i) => rows[i])),
  });
}
