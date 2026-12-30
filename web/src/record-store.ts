import { profileDatabase } from "../../src/window-storage.ts";
import { wav } from "./record-pcm";

export type Take = {
  id: string;
  started: number;
  rate: number;
  frames: number;
  flags: number[];
  complete: boolean;
  passages?: import("../../src/session-label").SessionTake["passages"];
};

// Audio and its index advance in one transaction. A tab crash leaves a playable prefix.
export function openTakes() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(profileDatabase("selecta-recordings"), 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore("takes", { keyPath: "id" });
      req.result.createObjectStore("pcm");
    };
    req.onerror = () => reject(req.error);
    req.onsuccess = () => resolve(req.result);
  });
}
function commit(tx: IDBTransaction) {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error);
  });
}
function range(id: string) {
  return IDBKeyRange.bound([id, 0], [id, Number.MAX_SAFE_INTEGER]);
}
export function append(db: IDBDatabase, take: Take, bytes: ArrayBuffer) {
  const tx = db.transaction(["pcm", "takes"], "readwrite");
  if (bytes.byteLength)
    tx.objectStore("pcm").put(new Blob([bytes]), [take.id, take.frames]);
  tx.objectStore("takes").put(take);
  return commit(tx);
}
export async function listTakes(db: IDBDatabase) {
  const tx = db.transaction("takes");
  const all = tx.objectStore("takes").getAll();
  await commit(tx);
  return (all.result as Take[]).sort((a, b) => b.started - a.started);
}
export async function readTake(db: IDBDatabase, take: Take) {
  const tx = db.transaction("pcm");
  const parts = tx.objectStore("pcm").getAll(range(take.id));
  await commit(tx);
  if (!parts.result.length) throw Error("Recording unavailable.");
  return wav(take.rate, parts.result);
}
export function removeTake(db: IDBDatabase, id: string) {
  const tx = db.transaction(["pcm", "takes"], "readwrite");
  tx.objectStore("takes").delete(id);
  tx.objectStore("pcm").delete(range(id));
  return commit(tx);
}
