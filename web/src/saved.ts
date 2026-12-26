// What practice keeps in this browser's IndexedDB: deck settings, edited
// demo rows, the catalogue, the demo rows, and where your music is (folder
// and file handles). Nothing leaves the browser.
const STORE = "saved";
let opened: Promise<IDBDatabase> | undefined;
const database = () =>
  (opened ??= new Promise<IDBDatabase>((ok, fail) => {
    const r = indexedDB.open("selecta-practice", 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE);
    r.onsuccess = () => ok(r.result);
    r.onerror = () => fail(r.error);
  }));
export async function load<T>(key: string): Promise<T | undefined> {
  const db = await database();
  return new Promise((ok) => {
    const r = db.transaction(STORE).objectStore(STORE).get(key);
    r.onsuccess = () => ok(r.result as T | undefined);
    r.onerror = () => ok(undefined);
  });
}
export async function keep(key: string, value: unknown) {
  const db = await database();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    tx.oncomplete = () => resolve();
    tx.onabort = () =>
      reject(tx.error ?? new Error("Could not save this browser's changes."));
    tx.objectStore(STORE).put(value, key);
  });
}
