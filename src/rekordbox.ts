import { attachBeatport } from "./beatport";
import { invoke } from "@tauri-apps/api/core";
import { send, type Library, type Song } from "./api";
import type { Playlist, SourceFolder } from "./music";
import { decorate } from "./music";
type Shelf = { rows: Song[]; lists: Playlist[]; outline?: SourceFolder[] };
let active: { epoch: number; pending: Promise<Shelf> } | undefined;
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
        resolve({ rows, lists: data.lists, outline: data.outline });
      } else worker.postMessage(null);
    };
    worker.postMessage(bytes, [bytes]);
  });
}

export async function browse(raw: Library) {
  const lib = decorate(raw),
    native = lib.native,
    catalog = lib.catalog,
    link = catalog?.linked;
  if (!native || !link?.native) {
    active = undefined;
    return attachBeatport(lib);
  }
  if (active?.epoch !== native.epoch) {
    const epoch = native.epoch;
    active = {
      epoch,
      pending: index(epoch).catch((e) => {
        if (active?.epoch === epoch) active = undefined;
        throw e;
      }),
    };
  }
  const original = await active.pending;
  const bindings = catalog?.native_ids ?? {};
  const rebound = (key: string) => bindings[key]?.id ?? key;
  const locked = new Set(catalog?.private_lists);
  const privateRows = new Set<string>();
  // Preserve the source order, including repeated playlist occurrences.
  link.outline = original.outline;
  link.lists = original.lists.map((list) => {
    if (locked.has(list.key)) for (const key of list.ids) privateRows.add(key);
    return { ...list, originIds: list.ids, ids: list.ids.map(rebound) };
  });
  const have = new Set(lib.songs.map((s) => s.id));
  for (const song of original.rows) {
    if (have.has(rebound(song.id))) continue;
    lib.songs.push(
      privateRows.has(song.id) ? { ...song, privateList: true } : song,
    );
  }
  return attachBeatport(lib);
}
export function sourceEpoch() {
  if (!active) throw Error("The library changed. Select the track again.");
  return active.epoch;
}
export async function resolveRow(key: string, epoch = sourceEpoch()) {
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
  return id.startsWith("rb:") ? (await resolveRow(id)).id : id;
}
