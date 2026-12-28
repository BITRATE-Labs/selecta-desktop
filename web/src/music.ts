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
import { periodicCheck } from "../../src/activity";
import { coverCache } from "./cover";
import { TemporaryFiles, type Source } from "./temporary-files";
import { TrackLoads } from "./track-loads";
import { load } from "./saved.ts";
import { savedTransaction } from "./profile-db.ts";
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
const DROP_AGAIN = "Added for this visit only. Drop it again.";

type Ask = <T>(req: Record<string, unknown>) => Promise<T>;
type Deliver = (id: string, done: Done & { ok: true }) => Promise<void>;
let module: WebAssembly.Module;
let ask: Ask;
let deliver: Deliver;
let demos: string[] = [];
const memory = new Map<string, Blob>();
const temporary = new TemporaryFiles((ids) => {
  for (const id of ids) cover.forget(id);
  void ask({ cmd: "desktop_closed", ids }).catch(() => {});
});
export const hasVaultTracks = () => temporary.hasVault;

/** A selection is a library row for this visit. A selected load uses the
 * normal desk command and can never replace a track on a busy deck. */
export async function chooseVault(
  original: File | undefined,
  expected: string,
  read: Source["read"],
  side?: number,
) {
  const file = original ?? temporary.fromVault(expected) ?? (await read());
  await chooseTemporary(file, expected, { kind: "vault", read }, side);
}
function chooseDesktop(
  file: File,
  expected: string,
  read: Source["read"],
  signal: AbortSignal,
  side?: number,
) {
  return chooseTemporary(
    file,
    expected,
    { kind: "desktop", read, signal },
    side,
  );
}
async function chooseTemporary(
  file: File,
  expected: string,
  source: Source,
  side?: number,
) {
  const desktop = source.kind === "desktop";
  if (desktop) source.signal.throwIfAborted();
  const name =
    (desktop ? "Computer/" : "Vault/") + file.name.replace(/[\\/]/g, "_");
  const row = (await foreground(job({ kind: "scan", file, name }))).info as Row;
  if (row.id !== expected)
    throw Error(
      desktop
        ? "This file has changed. Search again."
        : "This file has changed. Refresh your Vault.",
    );
  (row.meta ??= {}).DateAdded ??= localDay();
  temporary.remember(row.id, source, file);
  cover.forget(row.id);
  await ask({ cmd: "add_rows", [source.kind]: true, rows: [row] });
  if (desktop) source.signal.throwIfAborted();
  try {
    if (side !== undefined) {
      await ask({ cmd: "load_empty", id: row.id, side });
      // Start the deck's decode now. It also measures the grid.
      await serve();
    }
  } finally {
    void fillGrids();
  }
}

let places: Record<string, Place> = {};
let folders: FolderHandle[] = [];
const loads = new TrackLoads((id) => foreground(loadSource(id)));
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
let loading = 0;
export const preparingMusic = () => loading > 0;
// A large pending grid analysis can take much longer than a folder import.
// Only foreground loads, folder walks and scans need to block switching.
async function foreground<T>(work: Promise<T>) {
  loading++;
  try {
    return await work;
  } finally {
    loading--;
  }
}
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
  places = (await load<Record<string, Place>>("places")) ?? {};
  folders = (await load<FolderHandle[]>("folders")) ?? [];
  // Keep the short path for controllers and rooms. A sleeping, unattended
  // desk still notices a load from outside the page.
  periodicCheck(100, () => void serve(), { idleMs: 1000 });
  void reconnect();
  addEventListener("dragover", (e) => {
    if (e.dataTransfer?.types.includes("Files")) e.preventDefault();
  });
  addEventListener("drop", (e) => {
    if (!e.dataTransfer?.types.includes("Files")) return;
    e.preventDefault();
    void foreground(dropped(e.dataTransfer));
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
  browserMusic.selectaComputer = () =>
    void import("./desktop").then((v) => v.openDesktop(module, chooseDesktop));
  if (import.meta.env.VAULT_ENABLED)
    browserMusic.selectaVault = () =>
      void import("./vault").then((v) => v.openVault());
}

async function serve() {
  const ids = await ask<string[]>({ cmd: "wanted" }).catch(() => []);
  for (const id of ids) loads.request(id);
}

/** Use the same worker and in-flight decode as deck loads. */
let editorRequest = 0;
export function closeSample() {
  editorRequest++;
}
export async function prepareEditor(id: string) {
  if (!(await ask<boolean>({ cmd: "sample_cached", id })))
    await loads.prepare(id);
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
    const row = (
      await foreground(job({ kind: "scan", file, name: ADDED + file.name }))
    ).info as Row;
    (row.meta ??= {}).DateAdded ??= localDay();
    memory.set(row.id, file);
    cover.forget(row.id);
    await ask({ cmd: "add_rows", rows: [row] });
    id = row.id;
  }
  if (!id) throw "Choose a sample source";
  await prepareEditor(id);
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
    return done.info.analysis;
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
  const chosen = await temporary.file(id, allowDownload && !place);
  if (chosen) return chosen;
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
      const id = await ask<string | null>({ cmd: "grid_next" });
      if (!id) break;
      const measured = await loads
        .measure(id, async (track) => (await decode(track, true)).info.analysis)
        .then(
          (analysis) => ({ analysis }),
          () => ({}),
        );
      await ask({ cmd: "grid_done", id, ...measured });
    }
  } finally {
    filling = false;
  }
}

/** The `import` command: a folder, picked once and remembered. */
export async function importFolder(o: { nested?: boolean }) {
  const pick = (
    window as {
      showDirectoryPicker?: (o: object) => Promise<FolderHandle>;
    }
  ).showDirectoryPicker;
  if (!pick) {
    // Other browsers: the folder's files, for this visit.
    const files = await choose();
    if (!files) return null;
    return foreground(
      added(
        files
          .filter(
            (f) => o.nested || f.webkitRelativePath.split("/").length <= 2,
          )
          .map((file) => ({
            file,
            path: file.webkitRelativePath || file.name,
          })),
      ),
    );
  }
  let dir;
  try {
    dir = await pick({ id: "selecta-music", mode: "read" });
  } catch (e) {
    if ((e as Error).name === "AbortError") return null;
    throw e;
  }
  return foreground(importDirectory(dir, !!o.nested));
}
async function importDirectory(dir: FolderHandle, nested: boolean) {
  return added(await walk(dir, nested, await remember(dir)));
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
  // Folder positions are permanent. Allocate against the latest array so
  // concurrent imports in different tabs never assign one index twice.
  folders = await savedTransaction(
    ["folders"],
    "readwrite",
    (area, [saved]) => {
      const latest = (saved ?? []) as FolderHandle[];
      latest.push(dir);
      area.put(latest, "folders");
      return latest;
    },
  );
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
export async function added(found: Found[]): Promise<Report> {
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
  const located: Record<string, Place> = {};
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
          if (f.place) located[row.id] = f.place;
        } catch (e) {
          errors.push(f.path + " · " + String(e));
        }
        completed++;
        if (completed % 4 === 0) await progress(true);
      }),
    );
    if (cancelled) throw "Import stopped";
    if (Object.keys(located).length) {
      await savedTransaction(["places"], "readwrite", (area, [saved]) => {
        area.put({ ...(saved as Record<string, Place>), ...located }, "places");
      });
      Object.assign(places, located);
    }
    let fresh = 0;
    // A few hundred rows per request keeps each one short on the audio thread.
    for (let i = 0; i < rows.length || i === 0; i += 200) {
      const r = await ask<{ new: number }>({
        cmd: "add_rows",
        rows: rows.slice(i, i + 200),
      });
      fresh += r.new;
    }
    void fillGrids();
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
  bar.append("Allow access to play your tracks.", button);
  document.body.append(bar);
}
