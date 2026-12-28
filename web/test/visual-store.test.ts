import assert from "node:assert/strict";
import { resolveObjectURL } from "node:buffer";
import test from "node:test";
import {
  acquireVisualMedia,
  readVisuals,
  visualCommand,
  visualMedia,
  watchVisuals,
} from "../src/visual-store.ts";

// A transaction double for the browser API. Advance one read callback at a
// time and apply its writes together, with a controllable abort before commit.
function storage() {
  const rows = new Map<string, unknown>();
  const reads: string[] = [];
  let rejectWrite = false;
  const db = {
    createObjectStore() {},
    close() {},
    onversionchange: () => {},
    transaction(stores: string | string[], mode: string) {
      const writes = new Map<string, unknown>();
      let stopped = false;
      const tx = {
        error: new DOMException("Quota exceeded", "QuotaExceededError"),
        oncomplete: () => {},
        onabort: () => {},
        abort() {
          stopped = true;
        },
        objectStore(store: string) {
          assert.ok([stores].flat().includes(store));
          const put = (value: unknown, key: string) =>
            writes.set(store + key, structuredClone(value));
          return {
            put,
            add: put,
            delete: (key: string) => put(undefined, key),
            get(key: string) {
              reads.push(store);
              const request = { result: undefined as unknown, onsuccess() {} };
              queueMicrotask(() => {
                request.result = structuredClone(rows.get(store + key));
                request.onsuccess();
                if (stopped || (mode === "readwrite" && rejectWrite)) {
                  rejectWrite = false;
                  return tx.onabort();
                }
                for (const [k, v] of writes) {
                  if (v === undefined) rows.delete(k);
                  else rows.set(k, v);
                }
                tx.oncomplete();
              });
              return request;
            },
          };
        },
      };
      return tx;
    },
  };
  const indexedDB = {
    open() {
      const request = { result: db, onupgradeneeded() {}, onsuccess() {} };
      queueMicrotask(() => {
        if (!rows.size) request.onupgradeneeded();
        request.onsuccess();
      });
      return request;
    },
  };
  return {
    indexedDB,
    reads,
    rows,
    reopen: () => db.onversionchange(),
    fail: () => {
      rejectWrite = true;
    },
  };
}

function chooser() {
  let files: File[] = [];
  const document = {
    body: { append() {} },
    createElement(kind: string) {
      assert.equal(kind, "input");
      return {
        files,
        remove() {},
        onchange() {},
        oncancel() {},
        click() {
          if (files.length) this.onchange();
          else this.oncancel();
        },
      };
    },
  };
  class Image {
    naturalWidth = 64;
    naturalHeight = 64;
    src = "";
    async decode() {
      assert.equal(resolveObjectURL(this.src)?.type, "image/png");
    }
  }
  return {
    document,
    Image,
    choose: (...next: File[]) => {
      files = next;
    },
  };
}

test("inventory and local files commit together, survive reopen and notify only on success", async (t) => {
  const db = storage(),
    picker = chooser();
  const globals = {
    indexedDB: db.indexedDB,
    document: picker.document,
    Image: picker.Image,
  };
  for (const [key, value] of Object.entries(globals)) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => {
      if (old) Object.defineProperty(globalThis, key, old);
      else Reflect.deleteProperty(globalThis, key);
    });
  }
  let observed = 0;
  const unwatch = watchVisuals(() => {
    observed++;
  });
  t.after(unwatch);
  const importMedia = () => visualCommand({ action: "import" });
  assert.deepEqual(await importMedia(), []);
  assert.equal(observed, 0);
  const png = new File(
    [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13])],
    "Tile.png",
  );
  picker.choose(png, png);
  db.fail();
  await assert.rejects(importMedia(), /Browser storage is full/);
  assert.equal(observed, 0);
  assert.equal(db.rows.size, 0);
  assert.deepEqual(await importMedia(), ["tile.png", "tile-2.png"]);
  assert.equal(observed, 1);
  db.reopen();
  const updated = await readVisuals();
  assert.deepEqual(updated.media, ["tile-2.png", "tile.png"]);
  assert.ok(db.reads.every((name) => name === "inventory"));
  const lease = await acquireVisualMedia("tile.png");
  assert.ok(lease);
  assert.equal(resolveObjectURL(lease.url)?.size, png.size);
  lease.release();
  assert.equal(db.reads.filter((name) => name === "media").length, 1);
  assert.equal(await visualMedia("missing.png"), undefined);

  const create = {
    action: "layout",
    operation: "create",
    venue: "simple",
    name: "Panels",
    expectedRevision: 0,
    layout: {
      name: "screen",
      size: [1280, 720],
      zones: [{ id: "frame", rect: [0, 0, 1280, 720], content: "show" }],
    },
  };
  const results = await Promise.allSettled([
    visualCommand(create),
    visualCommand({ ...create, name: "More panels" }),
  ]);
  assert.deepEqual(
    results.map((r) => r.status),
    ["fulfilled", "rejected"],
  );
  assert.equal((await readVisuals()).savedLayouts.revision, 1);
  assert.equal(observed, 2);
  unwatch();
  await visualCommand({ action: "limit", on: true });
  assert.equal(await visualCommand({ action: "limit" }), true);
  assert.equal(observed, 2);
});
