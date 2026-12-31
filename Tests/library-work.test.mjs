import assert from "node:assert/strict";
import test, { after } from "node:test";
import { runnerImport } from "vite";

globalThis.window = new globalThis.EventTarget();
after(() => {
  delete globalThis.window;
});
const {
  module: { useLibraryWork },
} = await runnerImport("./src/library-work.ts");
const idle = { library_paused: false, importing: { active: false } };
const grids = { now: "track", done: 3, total: 7, paused: false };

test("the library row distinguishes a user pause, an automatic wait and a foreground import", () => {
  assert.equal(useLibraryWork({}).canPause, false);
  assert.equal(useLibraryWork(idle).canPause, true);
  assert.equal(useLibraryWork(idle).active, false);
  const scanning = useLibraryWork({ ...idle, library_scanning: "folders" });
  assert.equal(scanning.active, true);
  assert.match(scanning.status, /folders/);
  const measuring = useLibraryWork({ ...idle, grids });
  assert.equal(measuring.active, true);
  assert.match(measuring.status, /3\/7/);
  const deferred = { ...grids, paused: true };
  const waiting = useLibraryWork({ ...idle, grids: deferred });
  assert.equal(waiting.paused, false);
  assert.equal(waiting.active, false);
  assert.match(waiting.status, /resources/);
  const paused = { ...idle, library_paused: true };
  const finishing = useLibraryWork({ ...paused, grids });
  assert.equal(finishing.paused, true);
  assert.equal(finishing.active, true);
  assert.match(finishing.status, /Finishing/);
  assert.equal(useLibraryWork({ ...paused, grids: deferred }).active, false);
  assert.equal(useLibraryWork(paused).status, "Paused");
  const importing = useLibraryWork({ ...paused, importing: { active: true } });
  assert.equal(importing.active, false);
  assert.match(importing.status, /Import continues/);
});

test("the library control sends only explicit changes and refreshes on success", async () => {
  const requests = [];
  window.__TAURI_INTERNALS__ = {
    invoke: async (_, { req }) => requests.push(req),
  };
  let updates = 0;
  window.addEventListener("desk-changed", () => updates++);
  const work = useLibraryWork(idle);
  assert.deepEqual(requests, []);
  await work.setPaused(true);
  await work.setPaused(false);
  assert.deepEqual(
    requests,
    [true, false].map((paused) => ({
      cmd: "analysis",
      action: "pause_work",
      paused,
    })),
  );
  assert.equal(updates, 2);
  window.__TAURI_INTERNALS__.invoke = async () => {
    throw Error("Desk stopped");
  };
  await assert.rejects(work.setPaused(true), /Desk stopped/);
  assert.equal(updates, 2);
});
