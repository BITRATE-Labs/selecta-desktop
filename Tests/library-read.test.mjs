import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as tick } from "node:timers/promises";
import { build } from "esbuild";

// Drive the same mounted reader with deferred IPC responses.
const { outputFiles } = await build({
  entryPoints: ["src/app/library.ts"],
  bundle: true,
  write: false,
  format: "cjs",
  external: ["*"],
});
function reader() {
  const reads = [],
    writes = [],
    errors = [],
    busy = [];
  const dependencies = {
    useRef: (current) => ({ current }),
    useState: (x) => [x, (value) => busy.push(value)],
    useLayoutEffect: (fn) => fn(),
    useCallback: (fn) => fn,
    send: (cmd, args) => {
      assert.equal(cmd, "library");
      const call = Promise.withResolvers();
      reads.push({ ...call, args });
      return call.promise;
    },
    browse: async (x) => x,
    reconcilePlays: (x) => x,
    keepLibrary: (_, x) => x,
    openKnownTracks: async () => {},
    updatedPlaylists: () => undefined,
    complain: (error) => errors.push(error),
  };
  const fixture = { exports: {} };
  new Function("module", "require", outputFiles[0].text)(
    fixture,
    () => dependencies,
  );
  const { reload } = fixture.exports.useLibraryRead(
    {
      rawLibrary: { generation: 1, catalog: {} },
      library: (update) => writes.push(update({})),
    },
    { current: null },
  );
  return { reload, reads, writes, errors, busy };
}

test("overlapping library refreshes share the trailing read and wait for its fallback", async () => {
  const { reload, reads, writes, busy } = reader();
  const first = reload();
  let resolved = 0;
  const burst = Array.from({ length: 20 }, () =>
    reload().then(() => resolved++),
  );
  assert.equal(reads.length, 1);
  reads[0].resolve({ generation: 2 });
  await first;
  await tick();
  assert.equal(reads.length, 2);
  assert.deepEqual(reads[1].args, { since: 1 });
  reads[1].resolve({ generation: 22, placement: {} });
  await tick();
  assert.equal(reads.length, 3);
  assert.equal(reads[2].args, undefined);
  assert.equal(resolved, 0);
  assert.deepEqual(writes, []);
  assert.ok(busy.every(Boolean));
  reads[2].resolve({ generation: 22 });
  await Promise.all(burst);
  assert.equal(resolved, 20);
  assert.deepEqual(writes, [{ generation: 22 }]);
  assert.equal(busy.at(-1), false);
});

test("a stuck read cannot block a new request or overwrite its result", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { reload, reads, writes, busy } = reader();
  const first = reload(),
    second = reload();
  t.mock.timers.tick(150);
  await tick();
  assert.equal(reads.length, 2);
  reads[1].resolve({ generation: 3 });
  await second;
  assert.equal(busy.at(-1), false);
  reads[0].resolve({ generation: 2 });
  await first;
  assert.deepEqual(writes, [{ generation: 3 }]);
});

test("a failed read releases the next refresh and later retries", async () => {
  const { reload, reads, writes, errors, busy } = reader();
  const first = reload(),
    second = reload();
  reads[0].reject("old");
  await first;
  await tick();
  reads[1].reject("current");
  await second;
  assert.deepEqual(errors, ["current"]);
  assert.equal(busy.at(-1), false);
  const retry = reload();
  reads[2].resolve({ generation: 4 });
  await retry;
  assert.deepEqual(writes, [{ generation: 4 }]);
});

test("library changes nobody asked for wait together while a deck plays", async () => {
  const { outputFiles } = await build({
    entryPoints: ["src/app/snapshot.ts"],
    bundle: true,
    write: false,
    format: "cjs",
    external: ["*"],
  });
  const fixture = { exports: {} };
  const anything = new Proxy({}, { get: () => () => {} });
  new Function("module", "require", outputFiles[0].text)(
    fixture,
    () => anything,
  );
  const due = fixture.exports.libraryReads();
  let now = 0;
  const see = (generation, asked, { playing = true, active = false } = {}) =>
    due(
      {
        generation,
        asked,
        importing: { active },
        view: { board: { decks: [{ playing }] } },
      },
      (now += 1000),
    );
  assert.equal(see(1, 0), false);
  assert.equal(see(2, 0), false);
  // A command's own change brings the waiting one along.
  assert.equal(see(3, 1), true);
  assert.equal(see(3, 1), false);
  // Without one the first change waits no longer than the rest.
  const waited = Array.from({ length: 21 }, (_, i) => see(4 + i, 1));
  assert.equal(waited.indexOf(true), 20);
  // An import that ends, and a deck that stops.
  assert.equal(see(30, 1, { active: true }), false);
  assert.equal(see(30, 1), true);
  assert.equal(see(31, 1), false);
  assert.equal(see(31, 1, { playing: false }), true);
  assert.equal(see(32, 1, { playing: false }), true);
  // A desk that cannot tell them apart shows all of them at once.
  assert.equal(see(33, undefined), true);
});
