// A file ID covers the encoded audio and tags. A changed file gets a new ID.
// Linked database rows, browser file grants and room offers are temporary.
export type CoverRequest = {
  id: string;
  epoch?: number;
  linked?: { id: string; epoch: number };
  jacket?: boolean;
  size: "list" | "deck";
};
type Thumb = { url: string | null; found: 0 | 1 };
export type PictureStore = {
  get: (id: string) => Promise<Thumb | undefined>;
  put: (id: string, thumb: Thumb) => Promise<void>;
  index: () => Promise<Map<string, boolean>>;
};

function read<T>(req: IDBRequest<T>) {
  return new Promise<T>((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export function pictureStore(): PictureStore {
  let pending: Promise<IDBDatabase> | undefined;
  async function open() {
    if (!pending) {
      const req = indexedDB.open("selecta-thumbnails", 1);
      req.onupgradeneeded = () =>
        req.result.createObjectStore("pictures").createIndex("found", "found");
      pending = read(req).then((db) => {
        db.onversionchange = () => {
          db.close();
          pending = undefined;
        };
        return db;
      });
    }
    return pending;
  }
  return {
    async get(id) {
      const db = await open();
      const item = await read(
        db.transaction("pictures").objectStore("pictures").get(id),
      );
      if (item?.found === 0 && item.url === null) return item;
      if (
        item?.found === 1 &&
        typeof item.url === "string" &&
        /^data:image\/(?:jpeg|png|webp);base64,/.test(item.url)
      )
        return item;
    },
    async put(id, thumb) {
      const db = await open();
      await read(
        db
          .transaction("pictures", "readwrite")
          .objectStore("pictures")
          .put(thumb, id),
      );
    },
    async index() {
      const db = await open();
      const keys = db
        .transaction("pictures")
        .objectStore("pictures")
        .index("found");
      const [yes, no] = await Promise.all([
        read(keys.getAllKeys(1)),
        read(keys.getAllKeys(0)),
      ]);
      const result = new Map<string, boolean>();
      for (const key of yes) if (typeof key === "string") result.set(key, true);
      for (const key of no) if (typeof key === "string") result.set(key, false);
      return result;
    },
  };
}

export const imageKey = (r: CoverRequest) =>
  JSON.stringify([r.id, r.epoch, r.size, r.linked?.id, r.linked?.epoch]);
const durable = (req: CoverRequest) =>
  req.epoch === undefined &&
  req.size === "list" &&
  /^[0-9a-f]{64}$/i.test(req.id);

export function coverReader(
  fetch: (req: CoverRequest) => Promise<string | null>,
  disk?: PictureStore,
  limit = 1500,
) {
  const pending = new Map<string, Promise<string | null>>();
  const lists = new Map<string, string | null>(),
    decks = new Map<string, string | null>();
  const covered = new Map<string, boolean>();
  const jackets = new Map<string, boolean>();
  const known = async () => {
    if (!disk) return;
    const saved = await disk.index().catch(() => undefined);
    for (const [id, found] of saved ?? [])
      if (!covered.has(id)) covered.set(id, found);
  };
  const warm = known();
  async function embedded(req: CoverRequest) {
    const useDisk = disk && durable(req);
    if (useDisk) {
      await warm;
      if (covered.get(req.id) === false) return null;
      if (covered.has(req.id)) {
        const cached = await disk.get(req.id).catch(() => undefined);
        if (cached) return cached.url;
      }
    }
    const url = await fetch({ id: req.id, size: req.size, epoch: req.epoch });
    if (useDisk) {
      covered.set(req.id, !!url);
      void disk.put(req.id, { url, found: url ? 1 : 0 }).catch(() => {});
    }
    return url;
  }
  async function obtain(req: CoverRequest, key: string) {
    const local = await embedded(req);
    if (local || !req.linked) return local;
    const link = await fetch({ ...req.linked, size: req.size, jacket: true });
    jackets.set(key, !!link);
    return link;
  }
  function load(req: CoverRequest) {
    const key = imageKey(req);
    const memory = req.size === "list" ? lists : decks;
    const hit = memory.get(key);
    if (hit !== undefined) return Promise.resolve(hit);
    const inFlight = pending.get(key);
    if (inFlight) return inFlight;
    // A failed read (for example, a disconnected drive) stays retryable.
    const promise = obtain(req, key)
      .then((url) => {
        // Browser grants are revocable. The browser adapter owns their cache.
        if (!disk) return url;
        if (memory.size >= (memory === lists ? limit : 16))
          memory.delete(memory.keys().next().value!);
        memory.set(key, url);
        return url;
      })
      .finally(() => pending.delete(key));
    pending.set(key, promise);
    return promise;
  }
  return {
    warm,
    load,
    peek: (req: CoverRequest) =>
      (req.size === "list" ? lists : decks).get(imageKey(req)),
    linked: (req: CoverRequest) => jackets.get(imageKey(req)) === true,
    known: (req: CoverRequest) => {
      if (durable(req) && covered.has(req.id)) {
        const local = covered.get(req.id);
        return local || !req.linked ? local : jackets.get(imageKey(req));
      }
      const cached = lists.get(imageKey(req));
      return cached === undefined ? undefined : !!cached;
    },
  };
}
