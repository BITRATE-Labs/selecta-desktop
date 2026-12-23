// Your own music in practice. Folders and files you pick or drop are read
// here and never uploaded or changed. The desk in the AudioWorklet keeps the
// catalogue (rows, cues, grids); this page keeps where each track's file is,
// reads tags and decodes on Workers (decode-worker.ts) when a deck wants a
// track, and asks for a folder's permission again after a reload.
//
// Memory: a tab holds decoded audio only for tracks on a deck (the desk lets
// go of the rest when a new one arrives) and, briefly, the one being loaded.
// Nothing decoded is stored; a track is decoded again from its file each
// time it is loaded (about a second for seven minutes of FLAC).
import { browserMusic } from "../../src/browser-music";
import { coverCache } from "./cover";
import { load, keep } from "./saved.ts";
import type { Done, Job } from "./decode-worker";
import workerUrl from "./decode-worker.ts?worker&url";

import {
  AUDIO,
  RECONNECT,
  allowed,
  locate,
  walk,
  type FileHandle,
  type FolderHandle,
  type Found,
  type Handle,
  type Place,
} from "./folders.ts";

import { localDay } from "../../src/audio-filter";

type Row = { id: string; path: string; meta?: Record<string, string> };
export type Report = {
  count: number;
  new: number;
  lists: number;
  skipped: number;
  missing: number;
  errors: string[];
};
/** The library's folder for files dropped or picked one by one. */
const ADDED = "Added files/";
const DROP_AGAIN =
  "This track was added for this visit only. Drop it on the page again, or import its folder.";

type Ask = <T>(req: Record<string, unknown>) => Promise<T>;
type Deliver = (id: string, done: Done & { ok: true }) => Promise<void>;
let module: WebAssembly.Module;
let ask: Ask;
let deliver: Deliver;
let demos: string[] = [];
const memory = new Map<string, Blob>();
let cloud: Record<string, string> = {};
let places: Record<string, Place> = {};
let folders: FolderHandle[] = [];
const busy = new Map<string, Promise<void>>();
let cancelled = false;
/** For web/check-music.mjs: when each load was wanted, decoded and in. */
export const timings: {
  id: string;
  decodedMs: number;
  playableMs: number;
  frames: number;
}[] = [];

// A few Workers at a time, each ended after its job so its memory returns.
const slots = Math.max(
  2,
  Math.min(4, (navigator.hardwareConcurrency || 4) - 1),
);
let running = 0;
const queue: (() => void)[] = [];
async function job(work: Job) {
  if (running >= slots) await new Promise<void>((go) => queue.push(go));
  running++;
  const w = new Worker(workerUrl, { type: "module" });
  try {
    const done = await new Promise<Done>((ok, fail) => {
      w.onmessage = (e) => ok(e.data as Done);
      w.onerror = (e) => fail(e.message || "The decoder stopped");
      w.postMessage({ module, job: work });
    });
    if (!done.ok) throw done.error;
    return done;
  } finally {
    w.terminate();
    running--;
    queue.shift()?.();
  }
}

/** Generated rows exist only in the local mixer regression build. */
export async function startMusic(a: Ask, d: Deliver, wasm: WebAssembly.Module) {
  ask = a;
  deliver = d;
  module = wasm;
  if (
    import.meta.env.VITE_SELECTA_TEST_CRATE === "1" &&
    location.hostname === "127.0.0.1"
  ) {
    const rows = await Promise.all(
      [0, 1, 2, 3].map(
        async (n) =>
          (await job({ kind: "study", n, rowOnly: true })).info.row as Row,
      ),
    );
    await ask({ cmd: "demos", rows });
    demos = rows.map((r) => r.id);
  }
  cloud = (await load<Record<string, string>>("vault-sources")) ?? {};
  places = (await load<Record<string, Place>>("places")) ?? {};
  folders = (await load<FolderHandle[]>("folders")) ?? [];
  setInterval(() => void serve(), 100);
  void reconnect();
  addEventListener("dragover", (e) => {
    if (e.dataTransfer?.types.includes("Files")) e.preventDefault();
  });
  addEventListener("drop", (e) => {
    if (!e.dataTransfer?.types.includes("Files")) return;
    e.preventDefault();
    void dropped(e.dataTransfer);
  });
  // Also the way a headless check adds files (DOM.setFileInputFiles).
  const input = document.createElement("input");
  Object.assign(input, { type: "file", multiple: true, hidden: true });
  input.accept = ".wav,.wave,.flac,.mp3";
  input.dataset.id = "music-files";
  input.onchange = () => {
    const files = [...(input.files ?? [])];
    input.value = "";
    void tell(added(files.map((file) => ({ file, path: ADDED + file.name }))));
  };
  document.body.append(input);
  browserMusic.selectaFiles = () => input.click();
  if (import.meta.env.VAULT_ENABLED)
    browserMusic.selectaVault = () =>
      void import("./vault").then((v) => v.openVault());
}

async function serve() {
  const ids = await ask<string[]>({ cmd: "wanted" }).catch(() => []);
  for (const id of ids) if (!busy.has(id)) void prepare(id).catch(() => {});
}
function prepare(id: string) {
  const pending = busy.get(id);
  if (pending) return pending;
  const load = loadSource(id).finally(() => busy.delete(id));
  busy.set(id, load);
  return load;
}

/** Use the same worker and in-flight decode as deck loads. */
let editorRequest = 0;
export function closeSample() {
  editorRequest++;
}
export async function openSample<T>(req: { file?: boolean; id?: string }) {
  const ticket = ++editorRequest;
  let id = req.id;
  if (req.file) {
    const file = await new Promise<File | undefined>((resolve) => {
      const picker = document.createElement("input");
      picker.type = "file";
      picker.accept = ".wav,.wave,.flac,.mp3";
      picker.onchange = () => resolve(picker.files?.[0]);
      picker.oncancel = () => resolve(undefined);
      picker.click();
    });
    if (!file) return null;
    const row = (await job({ kind: "scan", file, name: ADDED + file.name }))
      .info as Row;
    (row.meta ??= {}).DateAdded ??= localDay();
    memory.set(row.id, file);
    cover.forget(row.id);
    await ask({ cmd: "add_rows", rows: [row], analyze: false });
    id = row.id;
  }
  if (!id) throw "Choose a sample source";
  if (!(await ask<boolean>({ cmd: "sample_cached", id }))) await prepare(id);
  if (ticket !== editorRequest) return null;
  return ask<T>({ cmd: "sample_open", id });
}

async function loadSource(id: string) {
  const began = performance.now();
  try {
    const n = demos.indexOf(id);
    const done =
      n >= 0 ? await job({ kind: "study", n }) : await decode(id, false);
    const decodedMs = performance.now() - began;
    await deliver(id, done);
    timings.push({
      id,
      decodedMs,
      playableMs: performance.now() - began,
      frames: done.info.frames as number,
    });
  } catch (e) {
    console.warn("selecta: could not load", id, String(e));
    await ask({ cmd: "refuse", id, error: String(e) }).catch(() => {});
    void reconnect();
    throw e;
  }
}
async function decode(id: string, measure: boolean) {
  const row = await ask<Row>({ cmd: "row", id });
  return job({
    kind: "decode",
    file: await fileOf(id),
    row: JSON.stringify(row),
    measure,
  });
}
export const cover = coverCache((id) => fileOf(id, false));

async function fileOf(id: string, allowDownload = true): Promise<Blob> {
  const kept = memory.get(id);
  if (kept) return kept;
  const place = places[id];
  if (allowDownload && !place && cloud[id] && import.meta.env.VAULT_ENABLED) {
    const file = await (await import("./vault")).download(cloud[id]);
    memory.set(id, file);
    return file;
  }
  if (!place) throw DROP_AGAIN;
  if ("handle" in place) {
    if (!(await allowed(place.handle))) throw RECONNECT;
    return place.handle.getFile();
  }
  const dir = folders[place.folder];
  if (!dir) throw DROP_AGAIN;
  return locate(dir, place.path);
}

/** Missing tempos, one track at a time on a Worker, as the desktop does. */
let filling = false;
async function fillGrids() {
  if (filling) return;
  filling = true;
  try {
    for (;;) {
      const next = await ask<{ id: string; epoch: number } | null>({
        cmd: "grid_next",
      });
      if (!next) break;
      const analysis = await decode(next.id, true).then(
        (d) => d.info.analysis,
        () => null,
      );
      await ask({ cmd: "grid_done", ...next, analysis });
    }
  } finally {
    filling = false;
  }
}

/** The `import` command: a folder, picked once and remembered. */
export async function importFolder(o: { nested?: boolean; analyze?: boolean }) {
  const pick = (
    window as {
      showDirectoryPicker?: (o: object) => Promise<FolderHandle>;
    }
  ).showDirectoryPicker;
  const analyze = o.analyze !== false;
  if (!pick) {
    // Other browsers: the folder's files, for this visit.
    const files = await choose();
    if (!files) return null;
    return added(
      files
        .filter((f) => o.nested || f.webkitRelativePath.split("/").length <= 2)
        .map((file) => ({ file, path: file.webkitRelativePath || file.name })),
      analyze,
    );
  }
  let dir;
  try {
    dir = await pick({ id: "selecta-music", mode: "read" });
  } catch (e) {
    if ((e as Error).name === "AbortError") return null;
    throw e;
  }
  return added(await walk(dir, !!o.nested, await remember(dir)), analyze);
}
export const cancelImport = () => {
  cancelled = true;
};
function choose() {
  return new Promise<File[] | null>((ok) => {
    const input = document.createElement("input");
    Object.assign(input, { type: "file", webkitdirectory: true });
    input.onchange = () => ok([...(input.files ?? [])]);
    input.oncancel = () => ok(null);
    input.click();
  });
}
async function remember(dir: FolderHandle) {
  for (const [i, f] of folders.entries())
    if (await f.isSameEntry(dir)) return i;
  folders.push(dir);
  await keep("folders", folders);
  return folders.length - 1;
}
async function dropped(data: DataTransfer) {
  // Handles must be asked for before the first await.
  const items = [...data.items].map((i) =>
    (
      i as {
        getAsFileSystemHandle?: () => Promise<FileHandle | FolderHandle | null>;
      }
    ).getAsFileSystemHandle?.(),
  );
  const files = [...data.files];
  const found: Found[] = [];
  for (const [i, pending] of items.entries()) {
    const h = await pending;
    if (h?.kind === "directory")
      await walk(h, true, await remember(h), undefined, found);
    else if (h)
      found.push({
        file: await h.getFile(),
        path: ADDED + h.name,
        place: { handle: h },
      });
    else if (files[i])
      found.push({ file: files[i], path: ADDED + files[i].name });
  }
  await tell(added(found));
}
/** Drops have no dialog to report to: the desk shows the summary. */
async function tell(report: Promise<Report>) {
  const text = await report.then(
    (r) =>
      [
        r.new + (r.new === 1 ? " new track" : " new tracks"),
        r.count - r.new ? r.count - r.new + " already in your library" : "",
        r.skipped + r.errors.length
          ? r.skipped + r.errors.length + " skipped"
          : "",
      ]
        .filter(Boolean)
        .join(" · "),
    (e) => String(e),
  );
  await ask({ cmd: "notice", text });
}

/** Read tags and edit IDs on Workers, then hand the rows to the desk. */
export async function added(
  found: Found[],
  analyze = true,
  entryId?: string,
): Promise<Report> {
  cancelled = false;
  const tracks = found.filter((f) => AUDIO.test(f.path));
  const total = tracks.length;
  let completed = 0;
  const progress = (active: boolean) =>
    ask({
      cmd: "importing",
      state: { active, folder: true, completed, total, cancel: cancelled },
    });
  await progress(true);
  const rows: Row[] = [];
  const addedOn = localDay();
  const errors: string[] = [];
  try {
    await Promise.all(
      tracks.map(async (f) => {
        if (cancelled) return;
        try {
          const row = (await job({ kind: "scan", file: f.file, name: f.path }))
            .info as Row;
          (row.meta ??= {}).DateAdded ??= addedOn;
          rows.push(row);
          memory.set(row.id, f.file);
          cover.forget(row.id);
          if (f.place) places[row.id] = f.place;

          if (entryId) cloud[row.id] = entryId;
        } catch (e) {
          errors.push(f.path + " · " + String(e));
        }
        completed++;
        if (completed % 4 === 0) await progress(true);
      }),
    );
    if (cancelled) throw "Import stopped. Your library is unchanged";
    await keep("places", places);
    if (entryId) await keep("vault-sources", cloud);
    let fresh = 0;
    // A few hundred rows per request keeps each one short on the audio thread.
    for (let i = 0; i < rows.length || i === 0; i += 200) {
      const r = await ask<{ new: number }>({
        cmd: "add_rows",
        rows: rows.slice(i, i + 200),
        analyze,
      });
      fresh += r.new;
    }
    if (analyze) void fillGrids();
    return {
      count: rows.length,
      new: fresh,
      lists: 0,
      skipped: found.length - total,
      missing: 0,
      errors,
    };
  } finally {
    await progress(false);
  }
}

/** One plain prompt while a remembered folder needs permission again. */
async function reconnect() {
  const handles: Handle[] = [
    ...folders,
    ...Object.values(places).flatMap((p) => ("handle" in p ? [p.handle] : [])),
  ];
  const waiting: Handle[] = [];
  for (const h of handles) if (!(await allowed(h))) waiting.push(h);
  let bar = document.querySelector<HTMLElement>(".reconnect");
  if (!waiting.length) return bar?.remove();
  if (bar) return;
  bar = document.createElement("div");
  bar.className = "reconnect";
  bar.setAttribute("role", "status");
  const button = document.createElement("button");
  button.dataset.id = "reconnect-music";
  button.textContent = "Reconnect your music folder";
  button.onclick = async () => {
    for (const h of waiting) await h.requestPermission?.({ mode: "read" });
    bar?.remove();
    void reconnect();
  };
  bar.append(
    "Your library is here. To play its tracks, the browser needs your permission again.",
    button,
  );
  document.body.append(bar);
}
