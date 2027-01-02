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
    withAnswer: (base, answer) =>
      answer.tracks.length ? { ...base, ...answer } : undefined,
    complain: (error) => errors.push(error),
  };
  const fixture = { exports: {} };
  new Function("module", "require", outputFiles[0].text)(
    fixture,
    () => dependencies,
  );
  const newest = { current: { generation: 1, catalog: {} } };
  const { reload } = fixture.exports.useLibraryRead(
    {
      newest,
      library: (x) => {
        newest.current = x;
        writes.push(x);
      },
    },
    { current: null },
  );
  return { reload, reads, writes, errors, busy, newest };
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
  reads[1].resolve({ generation: 22, tracks: [], lists: [] });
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

test("one edit is read once, whoever hears of it first", async () => {
  const { reload, reads, writes } = reader();
  const answer = (generation) => ({ generation, tracks: [{}], lists: [] });
  // The poll sees the step that an answer on its way already brings.
  const asked = reload();
  const poll = reload({ seen: 2 });
  reads[0].resolve(answer(2));
  await Promise.all([asked, poll]);
  assert.equal(reads.length, 1);
  assert.equal(writes.at(-1).generation, 2);
  await reload({ seen: 2 });
  assert.equal(reads.length, 1);
  // One it doesn't bring needs another.
  const late = reload();
  const next = reload({ seen: 4 });
  reads[1].resolve(answer(3));
  await late;
  await tick();
  assert.deepEqual(reads[2].args, { since: 3 });
  reads[2].resolve(answer(4));
  await next;
  assert.equal(writes.at(-1).generation, 4);
  // Nothing may be left out of a read that somebody wants whole.
  const event = reload({ whole: true });
  const other = reload();
  assert.deepEqual(reads[3].args, {});
  reads[3].resolve({ generation: 4 });
  await event;
  await tick();
  assert.deepEqual(reads[4].args, {}, "the first answer was too old");
  reads[4].resolve({ generation: 5, catalog: {} });
  await other;
  assert.equal(writes.at(-1).generation, 5);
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
  // The library was asked for before the first look at the desk.
  assert.equal(see(1, 0), true);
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
  // Files that arrive one after another, two seconds between reads.
  assert.equal(see(32, 1, { playing: false }), false);
  assert.equal(see(33, 1, { playing: false }), true);
  assert.equal(see(34, 2, { playing: false }), true, "an edit at once");
  // A desk that cannot tell them apart shows all of them at once.
  assert.equal(see(35, undefined), true);
});
