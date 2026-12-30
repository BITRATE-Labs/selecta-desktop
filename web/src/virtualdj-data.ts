// A snapshot contains no absolute paths or file handles. A list can only
// refer to a database row, and only a chosen local file can supply audio.
import type {
  Fields,
  Imported,
  LinkedLibrary,
  Playlist,
  SourceFolder,
} from "../../src/library-catalog.ts";
import type { SourceSummary } from "../../src/library-data.ts";
import { localDay } from "../../src/audio-filter.ts";
import { AUDIO } from "./folders.ts";

export type Pick = { file: File; path: string; kind: 0 | 1 | 2 | 3 };
type DataRow = {
  id: string;
  name: string | null;
  fields: Fields;
  cues?: Imported["cues"];
  tempos?: Fields[];
};
type Part = { rows: DataRow[]; skipped: number; dynamic?: boolean };
export type Snapshot = {
  link: LinkedLibrary;
  names: Record<string, string>;
  smart: number;
};

const lower = (s: string) => s.toLowerCase();
const strip = (s: string) =>
  s.replace(/\.(vdjfolder|xml|m3u8?|subfolders)$/i, "");
const stem = (s: string) => s.replace(/\.[^.]*$/, "");
const fold = (s: string) => s.replace(/\.subfolders$/i, "");
const database = /^database\.xml$/i;
const modern = /^my ?lists$/i;
const legacy = /^playlists$/i;
const old = /^folders$/i;
const history = /^history$/i;

/** Only the chosen database and saved lists. Ignore settings, backups,
 * cached service music and all unrelated files in the VirtualDJ folder. */
export function selected(files: File[]): Pick[] {
  const paths = files.map((file) => ({
    file,
    path: file.webkitRelativePath?.split("/").slice(1).join("/") || file.name,
  }));
  const hasLists = paths.some(
    ({ path }) =>
      modern.test(path.split("/")[0]) && /\.(xml|vdjfolder)$/i.test(path),
  );
  const list: Pick[] = [];
  let bytes = 0;
  for (const { file, path } of paths) {
    const parts = path.split("/");
    const root = parts[0],
      loose = parts.length === 1;
    if (
      parts.length > 34 ||
      parts.some((p) => !p || p === "." || p === ".." || p.includes("\\"))
    )
      continue;
    if (
      !loose &&
      !modern.test(root) &&
      !old.test(root) &&
      (!legacy.test(root) || hasLists) &&
      !history.test(root)
    )
      continue;
    if (loose && file.webkitRelativePath && !database.test(path)) continue;
    if (!loose && /^onlinemusic$/i.test(parts[1])) continue;
    let kind: Pick["kind"];
    if (loose && database.test(path)) kind = 0;
    else if (!loose && /^order$/i.test(file.name) && file.size <= 1024 * 1024)
      kind = 3;
    else if (
      /\.(xml|vdjfolder)$/i.test(file.name) &&
      (loose ||
        modern.test(root) ||
        history.test(root) ||
        (old.test(root) && /\.vdjfolder$/i.test(file.name)))
    )
      kind = 1;
    else if (
      /\.m3u8?$/i.test(file.name) &&
      (loose || legacy.test(root) || history.test(root))
    )
      kind = 2;
    else continue;
    bytes += file.size;
    if (
      list.length >= 25000 ||
      bytes > 128 * 1024 * 1024 ||
      (kind !== 0 && file.size > 32 * 1024 * 1024)
    )
      throw Error("Choose a smaller VirtualDJ library or fewer playlists.");
    list.push({ file, path, kind });
  }
  if (!list.some((p) => p.kind === 0))
    throw Error(
      "Choose the VirtualDJ folder that contains database.xml, or select database.xml with your playlists.",
    );
  return list;
}

function match(
  name: string | null | undefined,
  size: string | number | undefined,
) {
  return name &&
    AUDIO.test(name) &&
    Number.isSafeInteger(Number(size)) &&
    Number(size) > 0
    ? lower(name) + "\n" + String(Number(size))
    : undefined;
}
function remember(
  map: Map<string, string | null>,
  value: string | undefined,
  id: string,
) {
  if (!value) return;
  if (map.has(value) && map.get(value) !== id) map.set(value, null);
  else map.set(value, id);
}
function item(row: DataRow, issue = ""): Imported {
  const fields = { ...row.fields };
  if (!fields.Name && row.name) fields.Name = stem(row.name);
  for (const key of ["DateAdded", "LastPlayed"]) {
    if (!fields[key]) continue;
    const date = new Date(Number(fields[key]) * 1000);
    if (Number.isFinite(date.getTime())) fields[key] = localDay(date);
    else delete fields[key];
  }
  return {
    fields,
    tempos: row.tempos ?? [],
    cues: row.cues ?? [],
    markers: [],
    issue,
  };
}

// Build the index in the same worker that parses the files.
export async function snapshot(
  picks: Pick[],
  read: (pick: Pick) => Promise<Part>,
): Promise<Snapshot> {
  const items: LinkedLibrary["items"] = {},
    names: Record<string, string> = {};
  const lists: Playlist[] = [],
    outline: SourceFolder[] = [];
  let smart = 0,
    skipped = 0;
  const moved = new Map<string, string | null>();
  const order = new Map<string, number>();
  const queue: { pick: Pick; path: string; folder: string[]; name: string }[] =
    [];
  for (const pick of picks) {
    if (pick.kind === 0) {
      const part = await read(pick);
      skipped += part.skipped;
      for (const row of part.rows) {
        if (items[row.id]) {
          items[row.id].issue = "Multiple VirtualDJ songs use this path.";
          delete names[row.id];
          continue;
        }
        const key = match(row.name, row.fields.Size);
        items[row.id] = item(
          row,
          !key ? "VirtualDJ needs a local audio file with a saved size." : "",
        );
        if (row.name && key) names[row.id] = row.name;
        remember(moved, key, row.id);
      }
    } else if (pick.kind === 3) {
      const prefix = pick.path.slice(0, pick.path.lastIndexOf("/") + 1);
      (await pick.file.text()).split(/\r?\n/).forEach((line, n) => {
        if (line.trim()) order.set(lower(prefix + strip(line.trim())), n);
      });
    } else {
      const parts = pick.path.split("/");
      const name = stem(parts.pop()!);
      const root = parts.shift() ?? "";
      const folder = parts.map(fold);
      if (history.test(root)) folder.unshift("VirtualDJ history");
      queue.push({ pick, path: lower(pick.path), folder, name });
    }
  }
  // As on Windows, the converted My Lists version supersedes an older folder.
  const title = (q: (typeof queue)[number]) =>
    lower([...q.folder, q.name].join("/"));
  const converted = new Set(
    queue.filter((q) => modern.test(q.path.split("/")[0])).map(title),
  );
  const rank = (parts: string[], i: number) =>
    order.get([...parts.slice(0, i), strip(parts[i])].join("/")) ?? Infinity;
  queue.sort((a, b) => {
    const left = a.path.split("/"),
      right = b.path.split("/");
    for (let i = 0; i < Math.min(left.length, right.length); i++) {
      const delta =
        rank(left, i) - rank(right, i) ||
        strip(left[i]).localeCompare(strip(right[i]));
      if (delta) return delta;
    }
    return left.length - right.length;
  });
  const previous: string[] = [];
  const groups = new Set(
    queue.flatMap((q) =>
      q.folder.map((_, n) => lower(q.folder.slice(0, n + 1).join("/"))),
    ),
  );
  for (const q of queue) {
    if (old.test(q.path.split("/")[0]) && converted.has(title(q))) continue;
    let part: Part;
    try {
      part = await read(q.pick);
    } catch {
      // Keep a damaged list visible, without discarding unrelated lists.
      skipped++;
      part = { rows: [], skipped: 0 };
      q.name += " (could not be read)";
    }
    if (part.dynamic) {
      smart++;
      continue;
    }
    if (!part.rows.length && groups.has(title(q))) continue;
    skipped += part.skipped;
    const ids = part.rows.map((row) => {
      const target = items[row.id];
      const size = Number(row.fields.Size) || 0;
      if (target && (!size || Number(target.fields.Size) === size))
        return row.id;
      if (!target) {
        const key = match(row.name, size);
        const hit = key && moved.get(key);
        if (hit) return hit;
      }
      const id = "vdj:missing-" + row.id.slice(4) + "-" + size;
      items[id] ??= item(
        row,
        target
          ? "Playlist file size differs from the database."
          : "Missing from the selected VirtualDJ database.",
      );
      return id;
    });
    while (previous.length && previous.some((s, i) => s !== q.folder[i]))
      previous.pop();
    for (let depth = previous.length; depth < q.folder.length; depth++) {
      previous.push(q.folder[depth]);
      outline.push({
        key: "vdj-folder-" + encodeURIComponent(previous.join("/")),
        depth,
        name: q.folder[depth],
        at: lists.length,
      });
    }
    lists.push({
      key: "vdj-list-" + encodeURIComponent(q.path),
      name: q.name,
      folder: q.folder,
      ids,
    });
  }
  return {
    names,
    smart,
    link: {
      items,
      lists,
      outline,
      file: "database.xml",
      stamp: "",
      missing: 0,
      skipped_refs: skipped,
    },
  };
}

export type LocalFile = [string, string, number];
export function project(saved: Snapshot, files: LocalFile[]) {
  const local = new Map<string, string | null>(),
    source = new Map<string, string | null>();
  for (const [id, name, size] of files) remember(local, match(name, size), id);
  for (const [id, name] of Object.entries(saved.names))
    remember(source, match(name, saved.link.items[id].fields.Size), id);
  const ids: Record<string, { id: string; stamp: string }> = {};
  const candidates = new Map<string, string | null>();
  for (const [key, vdj] of source) {
    const id = local.get(key);
    if (vdj && id) remember(candidates, id, vdj);
  }
  for (const [id, key] of candidates) if (key) ids[key] = { id, stamp: "" };
  const rows = [];
  const items: LinkedLibrary["items"] = {};
  let missing = 0;
  for (const [id, entry] of Object.entries(saved.link.items)) {
    const target = ids[id]?.id;
    if (!target) {
      missing++;
      items[id] = entry.issue
        ? entry
        : {
            ...entry,
            issue:
              "Add the matching music file. The name and file size must be unique.",
          };
      continue;
    }
    items[target] = entry;
    const first = entry.tempos[0];
    const fields = entry.fields;
    rows.push({
      id: target,
      size: Number(fields.Size),
      name: saved.names[id],
      title: fields.Name,
      artist: fields.Artist,
      key: fields.Tonality,
      cues: entry.cues,
      bpm: Number(first?.Bpm || fields.AverageBpm) || undefined,
      grid: first ? Math.round(Number(first.Inizio) * 48000) : undefined,
    });
  }
  const lists = saved.link.lists.map((l) => ({
    ...l,
    originIds: l.ids,
    ids: l.ids.map((id) => ids[id]?.id ?? id),
  }));
  const link = { ...saved.link, items, lists, missing };
  const summary: SourceSummary = {
    epoch: 0,
    records: Object.keys(items).length,
    folders: link.outline?.length ?? 0,
    lists: lists.length,
    missing,
    smart: saved.smart,
    skipped: link.skipped_refs,
  };
  return { source: { link, ids }, summary, rows };
}
