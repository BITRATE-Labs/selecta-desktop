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
const parts = (path: string) => path.replaceAll("/", "\\").split("\\");
const plain = (path: string) =>
  parts(path).join("\\").replace(/\\+$/, "").toLowerCase();
const parent = (path: string) =>
  path.slice(0, Math.max(0, path.lastIndexOf("\\")));
const byName = (a: { name: string }, b: { name: string }) =>
  a.name.localeCompare(b.name, undefined, { numeric: true });

function branch({ name, inside }: Node, key: string): Folder {
  const folders = [...inside.values()]
    .map((node) => branch(node, key + "\\" + node.name))
    .sort(byName);
  return { key, name, folders };
}

/**
 * The folders the DJ added, with what is inside them. `pick` also answers for
 * any other folder that has tracks, so a pane saved on one still shows it.
 */
export function folderTree(songs: Song[], added: string[]) {
  const dirs = new Map<string, { path: string; songs: Song[] }>();
  for (const song of songs) {
    const path = song.path.replace(/[/\\][^/\\]+$/, "");
    const key = plain(path);
    const dir = dirs.get(key);
    if (dir) dir.songs.push(song);
    else dirs.set(key, { path, songs: [song] });
  }
  const roots = new Map(
    added.map((path): [string, { path: string; node: Node }] => {
      const spelled = parts(path).join("\\").replace(/\\+$/, "");
      const name = spelled.split("\\").pop()!;
      return [
        plain(path),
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
  const tops = [...roots.keys()].filter((key) => !above(key, false));
  for (const key of roots.keys()) if (!tops.includes(key)) roots.delete(key);
  for (const [key, { path }] of dirs) {
    const top = above(key, true);
    if (!top) continue;
    let { node } = roots.get(top)!;
    for (const name of parts(path).slice(top.split("\\").length)) {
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
  for (const folder of folders) {
    const same = folders.filter(
      (f) => f.name.toLowerCase() === folder.name.toLowerCase(),
    );
    if (same.length < 2) continue;
    const near = (f: Folder) => parent(f.key).split("\\").pop()!;
    const clash = same.some(
      (f) =>
        f !== folder && near(f).toLowerCase() === near(folder).toLowerCase(),
    );
    folder.place = clash ? parent(folder.key) : near(folder);
  }
  folders.sort(
    (a, b) => byName(a, b) || (a.place ?? "").localeCompare(b.place ?? ""),
  );
  const under = (source: string) => {
    const key = plain(source);
    return [...dirs].filter(([d]) => d === key || d.startsWith(key + "\\"));
  };
  return {
    folders,
    has: (source: string) =>
      roots.has(plain(source)) || under(source).length > 0,
    pick: (source: string) => under(source).flatMap(([, dir]) => dir.songs),
  };
}
