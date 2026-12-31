import { exportLayout, readLayout } from "../../src/visual-exchange.ts";
import { isVisualClip, isVisualImage } from "../../src/visual-media.ts";
import { withFirstScenes } from "../../src/visual-layout-store.ts";
import type { Program, Venue } from "../../src/visual-show.ts";
import { profileDatabase } from "../../src/window-storage.ts";
import { capture } from "./visual-capture.ts";
import {
  mediaLeases,
  pickVisualFiles,
  prepareAsset,
  storedBlob,
  type Asset,
} from "./visual-assets.ts";
import {
  editVisuals,
  emptyVisuals,
  type BrowserVisuals,
} from "./visual-inventory.ts";

const inventory = "inventory",
  media = "media",
  current = "current";
let opened: Promise<IDBDatabase> | undefined;

function connect() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(Error("Allow browser storage to use visuals."));
      return;
    }
    const request = indexedDB.open(profileDatabase("selecta-visuals"), 1);
    let blocked = false;
    request.onupgradeneeded = () => {
      request.result.createObjectStore(inventory);
      request.result.createObjectStore(media);
    };
    request.onblocked = () => {
      blocked = true;
      reject(Error("Close other Selecta tabs to upgrade visuals."));
    };
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      if (blocked) return db.close();
      db.onversionchange = () => {
        opened = undefined;
        db.close();
      };
      db.onclose = () => {
        opened = undefined;
      };
      resolve(db);
    };
  });
}

function database() {
  return (opened ??= connect().catch((error) => {
    opened = undefined;
    throw error;
  }));
}

const changes = new EventTarget();
const notify = () => changes.dispatchEvent(new Event("change"));
let channel: BroadcastChannel | undefined;
function updates() {
  if (!channel && typeof window !== "undefined") {
    try {
      channel = new BroadcastChannel(profileDatabase("selecta-visuals"));
      channel.onmessage = notify;
    } catch {
      // A tab with cross-tab messaging blocked still updates its own output.
    }
  }
  return channel;
}

export function watchVisuals(changed: () => void) {
  updates();
  changes.addEventListener("change", changed);
  return () => changes.removeEventListener("change", changed);
}

async function read(store: string, key: string) {
  const db = await database();
  return new Promise<unknown>((resolve, reject) => {
    const tx = db.transaction(store);
    const request = tx.objectStore(store).get(key);
    tx.oncomplete = () => resolve(request.result);
    tx.onabort = () => reject(tx.error);
  });
}

function stateOf(raw: unknown) {
  const data = raw === undefined ? emptyVisuals() : (raw as BrowserVisuals);
  return { ...data, savedLayouts: withFirstScenes(data.savedLayouts) };
}

/** The inventory contains names, never media bytes or temporary URLs. */
export async function readVisuals(): Promise<BrowserVisuals> {
  const data = stateOf(await read(inventory, current));
  capture.restore(data.shows);
  return data;
}

export async function visualMedia(name: string): Promise<Blob | undefined> {
  if (!isVisualImage(name) && !isVisualClip(name, true)) return;
  return storedBlob(name, await read(media, name));
}

export const acquireVisualMedia = mediaLeases(visualMedia);

type Command = Record<string, unknown>;

function storageFailure(error: DOMException | null) {
  if (error?.name === "QuotaExceededError")
    return Error(
      "Browser storage is full. Free up space or choose a smaller file.",
    );
  return error ?? Error("Could not save visuals in this browser.");
}

// Never keep a transaction open while the user picks a file or codecs probe
// its metadata. A write either commits all blobs and the index or neither.
async function commit(
  command: Command,
  files: Asset[],
  grant?: ReturnType<typeof capture.consume>,
) {
  const db = await database();
  const reply = await new Promise<unknown>((resolve, reject) => {
    const stores =
      files.length || command.action === "logo"
        ? [inventory, media]
        : [inventory];
    const tx = db.transaction(stores, "readwrite");
    const table = tx.objectStore(inventory);
    const read = table.get(current);
    let result: unknown, failure: unknown;
    read.onsuccess = () => {
      try {
        const draft = stateOf(read.result);
        result = editVisuals(
          draft,
          command,
          (name, blob) => {
            const assets = tx.objectStore(media);
            if (blob) assets.add(blob, name);
            else assets.delete(name);
          },
          files,
          !!grant,
        );
        table.put(draft, current);
      } catch (error) {
        failure = error;
        tx.abort();
      }
    };
    tx.oncomplete = () => resolve(result);
    tx.onabort = () => reject(failure ?? storageFailure(tx.error));
  });
  if (command.action === "take")
    capture.published(command.venue as Venue, reply as Program, grant);
  notify();
  try {
    updates()?.postMessage(null);
  } catch {
    // The local commit is complete even if another tab cannot be notified.
    channel?.close();
    channel = undefined;
  }
  return reply;
}

export function layoutDownload(data: unknown) {
  const width = (data as { layout?: { size?: number[] } })?.layout?.size?.[0];
  const { layout } = readLayout(
    data,
    width === 1920 ? [1920, 1080] : [1280, 720],
  );
  const json = JSON.stringify(exportLayout(layout), null, 2);
  const blob = new Blob([json], { type: "application/json" });
  if (blob.size > 262144) throw Error("Layout exceeds 256 KiB.");
  return blob;
}

function download(data: unknown) {
  const url = URL.createObjectURL(layoutDownload(data));
  try {
    const link = document.createElement("a");
    link.download = "Selecta-layout.json";
    link.href = url;
    link.click();
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return null;
}

async function importFiles(command: Command, logo: boolean) {
  if ("paths" in command || "path" in command)
    throw Error("Choose local files in this browser.");
  const selected = await pickVisualFiles(logo);
  if (!selected.length) return logo ? (await readVisuals()).logo : [];
  const files: Asset[] = [];
  for (const file of selected) files.push(await prepareAsset(file, logo));
  return commit(command, files);
}

export async function visualCommand(request: Command): Promise<unknown> {
  const grant = capture.consume(request);
  const command = structuredClone(request);
  delete command.captureTake;
  if (command.action === "list") return readVisuals();
  if (command.action === "limit" && typeof command.on !== "boolean")
    return (await readVisuals()).limitFlashes;
  if (command.action === "export_layout") return download(command.data);
  if (command.action === "import") return importFiles(command, false);
  if (command.action === "logo" && command.pick && !command.remove)
    return importFiles(command, true);
  return commit(command, [], grant);
}
