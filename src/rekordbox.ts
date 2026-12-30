import { attachBeatport } from "./beatport";
import { invoke } from "@tauri-apps/api/core";
import { send, type Library, type Song } from "./api";
import type { Playlist, SourceFolder } from "./music";
import { decorate, links, linkSource, providers, type Provider } from "./music";
type Shelf = {
  covers?: string[];
  rows: Song[];
  lists: Playlist[];
  outline?: SourceFolder[];
};
type SourceName = Provider | "xml";
const active = new Map<
  SourceName,
  { epoch: number; pending: Promise<Shelf>; jackets?: Map<string, string> }
>();
export function rowSource(id: string): SourceName | undefined {
  if (id.startsWith("rb:") || id.startsWith("rk-list-")) return "xml";
  if (id.startsWith("serato:") || id.startsWith("serato-list-"))
    return "serato";
  if (id.startsWith("vdj:") || id.startsWith("vdj-list-")) return "virtualdj";
  return providers.find(
    (key) => id.startsWith(key + ":") || id.startsWith(key + "-list-"),
  );
}
export function selectedEpoch(lib: Library, key: string) {
  const name = rowSource(key);
  return name === "xml"
    ? lib.native?.epoch
    : name
      ? lib.collections?.[name]?.epoch
      : undefined;
}
const pausedReads = new Map<string, Promise<Song>>();

async function index(epoch: number): Promise<Shelf> {
  const bytes = await invoke<ArrayBuffer>("library_index", { epoch });
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./catalog-worker.ts", import.meta.url), {
      type: "module",
      name: "Library",
    });
    const rows: Song[] = [];
    const fail = () => {
      worker.terminate();
      reject(new Error("The library index could not open. Try Refresh."));
    };
    worker.onerror = fail;
    worker.onmessage = ({ data }: MessageEvent<Shelf | { failed: true }>) => {
      if ("failed" in data) return fail();
      rows.push(...data.rows);
      if (data.lists) {
        worker.terminate();
        resolve({
          rows,
          lists: data.lists,
          outline: data.outline,
          covers: data.covers,
        });
      } else worker.postMessage(null);
    };
    worker.postMessage(bytes, [bytes]);
  });
}

function sourceShelf(name: SourceName, epoch: number) {
  let shelf = active.get(name);
  if (shelf?.epoch !== epoch) {
    shelf = {
      epoch,
      pending: index(epoch).catch((e) => {
        if (active.get(name)?.epoch === epoch) active.delete(name);
        throw e;
      }),
    };
    active.set(name, shelf);
  }
  return shelf;
}

function jacketIndex(covers: string[], rebound: (key: string) => string) {
  const jackets = new Map<string, string>();
  for (const row of covers) jackets.set(rebound(row), row);
  return jackets;
}

function removeDetached(current: ReturnType<typeof links>) {
  for (const name of active.keys()) {
    if (!current.some((s) => s.key === name && s.link.native))
      active.delete(name);
  }
}

export async function browse(raw: Library) {
  const lib = decorate(raw),
    catalog = lib.catalog;
  if (!catalog) {
    active.clear();
    return attachBeatport(lib);
  }
  const current = links(catalog);
  removeDetached(current);
  const locked = new Set(catalog.private_lists);
  const have = new Set(lib.songs.map((s) => s.id));
  const bindings = { ...catalog.native_ids };
  for (const { key: name, link } of current) {
    if (!link.native) continue;
    const summary = name === "xml" ? lib.native : lib.collections?.[name];
    if (!summary) {
      active.delete(name);
      continue;
    }
    const { epoch } = summary;
    const shelf = sourceShelf(name, epoch);
    const original = await shelf.pending;
    const from = linkSource(name);
    if (name !== "xml")
      Object.assign(bindings, catalog.collections?.[name]?.ids);
    const rebound = (key: string) => bindings[key]?.id ?? key;
    if (name === "xml" && original.covers)
      shelf.jackets = jacketIndex(original.covers, rebound);
    const privateRows = new Set<string>();
    link.outline = original.outline;
    link.lists = original.lists.map((list) => {
      if (locked.has(list.key))
        for (const key of list.ids) privateRows.add(key);
      return { ...list, originIds: list.ids, ids: list.ids.map(rebound) };
    });
    for (const song of original.rows) {
      const id = rebound(song.id);
      if (have.has(id)) continue;
      lib.songs.push({
        ...song,
        from,
        privateList: privateRows.has(song.id),
        // The file changed since it was marked, or moved.
        privateTrack: song.id in (catalog.private_from ?? {}),
      });
      have.add(id);
    }
  }
  catalog.native_ids = bindings;
  return attachBeatport(lib);
}
export function linkedJacket(id: string) {
  const shelf = active.get("xml"),
    key = shelf?.jackets?.get(id);
  if (shelf && key) return { id: key, epoch: shelf.epoch };
}
export function sourceEpoch(key = "rb:") {
  const name = rowSource(key);
  const current = name && active.get(name);
  if (!current) throw Error("The library changed. Select the track again.");
  return current.epoch;
}
export async function resolveRow(key: string, epoch = sourceEpoch(key)) {
  const request = epoch + "|" + key;
  let job = pausedReads.get(request);
  if (!job) {
    job = send<Song>("native_resolve", { epoch, key }).finally(() =>
      pausedReads.delete(request),
    );
    pausedReads.set(request, job);
  }
  return job;
}
export async function exactId(id: string) {
  return rowSource(id) ? (await resolveRow(id)).id : id;
}
