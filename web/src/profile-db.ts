// All local tracks keep their original database. Profile-specific records
// use separate keys in that same store so playlist and track edits commit
// together, including when several desks are open.
const store = "saved";
let opened: Promise<IDBDatabase> | undefined;

function connect() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("selecta-practice", 1);
    request.onupgradeneeded = () => request.result.createObjectStore(store);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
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

export function database() {
  return (opened ??= connect().catch((error) => {
    opened = undefined;
    throw error;
  }));
}

// Read the whole selection under a single lock. Only synchronous work may
// run inside apply. A caller never sees an optimistic result before commit.
export async function savedTransaction<T>(
  keys: string[],
  mode: IDBTransactionMode,
  apply: (area: IDBObjectStore, values: unknown[]) => T,
) {
  const db = await database();
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction(store, mode);
    const area = tx.objectStore(store);
    const reads = keys.map((key) => area.get(key));
    let result: T, failure: unknown;
    reads[reads.length - 1].onsuccess = () => {
      try {
        result = apply(
          area,
          reads.map((read) => read.result),
        );
      } catch (error) {
        failure = error;
        tx.abort();
      }
    };
    tx.oncomplete = () => resolve(result);
    tx.onabort = () =>
      reject(
        failure ?? tx.error ?? Error("Could not save to browser storage."),
      );
  });
}
