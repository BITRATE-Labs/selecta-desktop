import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PracticeDesk } from "../src/practice-wasm.ts";
import { LibraryRows } from "../src/library-rows.ts";
import type { Library } from "../../src/api";

const json = (value: unknown) =>
  new TextEncoder().encode(JSON.stringify(value));
const module = new WebAssembly.Module(
  readFileSync(new URL("../public/listener.wasm", import.meta.url)),
);

test("the browser applies song changes to its own version and discards revoked selections", async () => {
  const desk = new PracticeDesk(
    module,
    crypto.getRandomValues(new Uint8Array(32)),
  );
  const none = new Uint8Array();
  assert.ok(desk.open(none, none, none, json([])).ok);
  const ask = (req: object) => {
    const r = desk.request(json(req));
    const text = new TextDecoder().decode(r.data);
    assert(r.ok, text);
    return JSON.parse(text);
  };
  const cache = new LibraryRows();
  const count: number[] = [];
  const library = () =>
    cache.read(async (song_version) => {
      const result = ask({ cmd: "library", song_version });
      count.push(result.songs.length);
      return result;
    });
  const row = (n: number) => ({
    id: n.toString(16).padStart(64, "0"),
    title: "Title " + n,
    artist: "Artist",
    path: "test/" + n + ".wav",
    key: "",
    tagged: true,
    has_grid: true,
    marks: { bpm: 127, grid: 0, cue: 0, drop: 0 },
    meta: {},
  });
  const expectFull = async () => {
    const live = await library();
    const full = ask({ cmd: "library" }) as Library;
    assert.deepEqual(live.songs, full.songs);
    const catalog = (lib: Library) => ({
      ...lib.catalog,
      private_tracks: [...(lib.catalog.private_tracks ?? [])].sort(),
    });
    assert.deepEqual(catalog(live), catalog(full));
    return live;
  };
  ask({ cmd: "add_rows", rows: [row(4), row(2)] });
  const local = await expectFull();
  ask({ cmd: "add_rows", desktop: true, rows: [row(1), row(3), row(5)] });
  const withVisit = await expectFull();
  assert.equal(local.songs.length, 2);
  assert.equal(withVisit.songs.length, 5);
  const pending = Promise.withResolvers<void>();
  const old = cache.read(async (song_version) => {
    const result = ask({ cmd: "library", song_version });
    await pending.promise;
    return result;
  });
  ask({ cmd: "add_rows", vault: true, rows: [row(3)] });
  ask({ cmd: "desktop_closed", ids: [1, 2, 3, 5].map((n) => row(n).id) });
  const remaining = await expectFull();
  assert.deepEqual(
    remaining.songs.map((s) => s.id),
    [2, 3, 4].map((n) => row(n).id),
  );
  assert.equal(withVisit.songs.length, 5);
  assert.deepEqual(count, [2, 3, 0]);
  pending.resolve();
  assert.equal(await old, remaining);
  assert.equal((await library()).songs, remaining.songs);
  ask({
    cmd: "add_rows",
    rows: Array.from({ length: 40 }, (_, i) => row(i + 10)),
  });
  await expectFull();
  assert.equal(count.at(-1), 43);
});

test("a browser desk rejects a short seed before entering the module", () => {
  assert.throws(() => new PracticeDesk(module, new Uint8Array(31)), /32-byte/);
});
