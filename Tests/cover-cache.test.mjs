import test from "node:test";
import assert from "node:assert/strict";
import { coverReader } from "../src/cover-cache.ts";
import {
  artworkCopies,
  retainCoverMatches,
  scanCovers,
} from "../src/artwork-scan.ts";

const a = "a".repeat(64),
  b = "b".repeat(64);
const req = { id: a, size: "list" };
const store = () => {
  const records = new Map();
  return {
    records,
    async put(id, item) {
      records.set(id, item);
    },
    async get(id) {
      return records.get(id);
    },
    async index() {
      return new Map([...records].map(([id, item]) => [id, !!item.found]));
    },
  };
};

test("list reads share one lookup, deck artwork is independent and only small pictures persist", async () => {
  const disk = store();
  const calls = [];
  const read = coverReader(
    async (input) => {
      calls.push(input);
      return input.id === a ? input.size : null;
    },
    disk,
    1,
  );
  const list = read.load(req);
  assert.equal(list, read.load(req));
  assert.deepEqual(
    await Promise.all([list, read.load({ ...req, size: "deck" })]),
    ["list", "deck"],
  );
  assert.equal(calls.length, 2);
  assert.equal(read.peek(req), "list");
  await read.load({ id: b, size: "list" });
  assert.equal(read.peek(req), undefined);
  assert.equal(read.known(req), true);
  assert.equal(await read.load(req), "list");
  assert.equal(calls.length, 3);
  const again = coverReader(async () => {
    throw Error("no disk read needed");
  }, disk);
  await again.warm;
  assert.equal(again.known({ id: b, size: "list" }), false);
  assert.equal(await again.load(req), "list");
  assert.equal(await again.load({ id: b, size: "list" }), null);
  assert.equal(disk.records.size, 2);
});

test("Rekordbox pictures are scoped to an open local row and never written into the music file cache", async () => {
  const disk = store(),
    calls = [];
  const read = coverReader(async (x) => {
    calls.push(x);
    return x.jacket ? "picture " + x.epoch : null;
  }, disk);
  const linked = { ...req, linked: { id: "rb:4", epoch: 2 } };
  assert.equal(await read.load(req), null);
  assert.equal(read.known(linked), undefined);
  assert.equal(await read.load(linked), "picture 2");
  assert.equal(read.known(linked), true);
  assert.ok(read.linked(linked));
  assert.deepEqual(calls[1], {
    id: "rb:4",
    epoch: 2,
    size: "list",
    jacket: true,
  });
  assert.equal(
    await read.load({ ...req, linked: { id: "rb:4", epoch: 3 } }),
    "picture 3",
  );
  assert.equal(calls.length, 3);
  assert.equal(await read.load(req), null);
  assert.deepEqual(disk.records.get(a), { found: 0, url: null });
  await read.load({ id: "rb:4", epoch: 3, size: "list" });
  assert.equal(disk.records.size, 1);
});

test("a temporary read error or revoked file handle cannot pin stale artwork", async () => {
  let calls = 0;
  const disk = store();
  const read = coverReader(async () => {
    if (++calls === 1) throw Error("offline");
    return "thumb";
  }, disk);
  await assert.rejects(read.load(req), /offline/);
  assert.equal(disk.records.size, 0);
  assert.equal(read.known(req), undefined);
  assert.equal(await read.load(req), "thumb");
  let allowed = true;
  const web = coverReader(async () => (allowed ? "thumb" : null));
  assert.equal(await web.load(req), "thumb");
  allowed = false;
  assert.equal(web.peek(req), undefined);
  assert.equal(await web.load(req), null);
});

const song = (id, extra = {}) => ({
  id,
  path: id + ".wav",
  title: "Example",
  artist: "Studio",
  ...extra,
});
test("paused cover matching drops stale permissions, pairings and release data", () => {
  const meta = { Album: "North", Label: "Studio", Year: "2025" };
  const files = [
    song("title", { meta }),
    song("donor", { meta }),
    song("matched"),
    song("source"),
  ];
  const links = [["matched", "source"]];
  const matches = new Map([["title", "donor"], ...links]);
  assert.equal(retainCoverMatches(matches, files, links), matches);
  assert.deepEqual(
    [...retainCoverMatches(matches, files, [])],
    [["title", "donor"]],
  );
  for (const field of [
    "privateTrack",
    "privateList",
    "inheritedLock",
    "remote",
    "unavailable",
  ]) {
    for (const i of [0, 1, 2, 3]) {
      const changed = files.with(i, { ...files[i], [field]: true });
      assert.deepEqual(
        [...retainCoverMatches(matches, changed, links)],
        i < 2 ? links : [["title", "donor"]],
      );
    }
  }
  assert.deepEqual(
    [...retainCoverMatches(matches, files.slice(1), links)],
    links,
  );
  assert.deepEqual(
    [...retainCoverMatches(matches, files.with(1, song("donor")), links)],
    links,
  );
  assert.equal(retainCoverMatches(matches, [], links).size, 0);
});
test("matched art prefers verified pairs and excludes private, offline, cloud and room rows", () => {
  const meta = { Album: "North", Year: "2025", Label: "Studio" };
  const files = [
    song("first", { meta }),
    song("second", { meta }),
    song("copy"),
    song("other", { meta: { ...meta, Year: "2024" } }),
    song("private", { meta, privateList: true }),
    song("blocked", { inheritedLock: true }),
    song("reason", { meta, lockReason: "private" }),
    song("absent", { meta, supplier: "" }),
    song("supplied", { meta, supplier: "DJ" }),
    song("detached", { unavailable: true }),
    song("peer", { remote: true }),
    song("cloud", { vaultEntry: true }),
    song("room", { roomContribution: true }),
    song("friend", { friendPlay: true }),
  ];
  const found = new Map(
    files.map(({ id }) => [id, id === "copy" || id === "first"]),
  );
  const links = files.slice(4).map(({ id }) => ["copy", id]);
  assert.deepEqual(
    [...artworkCopies(files, found, links)],
    [["second", "first"]],
  );
  assert.deepEqual(
    [...artworkCopies(files, found, [...links, ["second", "copy"]])],
    [["second", "copy"]],
  );
  assert.deepEqual(
    [...artworkCopies(files, found, [["copy", "second"]])],
    [["second", "copy"]],
  );
});

test("background passes count cached and linked covers, yield to foreground work and stop on cancellation", async () => {
  const songs = [
    song("cached"),
    song("duplicate"),
    song("unreadable"),
    song("empty"),
    song("linked"),
    song("no permission", { friendPlay: true }),
  ];
  const loaded = [],
    progress = [];
  const work = {
    request: (id) => ({ id, size: "list" }),
    known: ({ id }) => (id === "cached" ? true : undefined),
    linked: ({ id }) => id === "linked",
    load: async ({ id }) => {
      loaded.push(id);
      if (id === "unreadable") throw Error("try later");
      return id === "linked" ? "cover" : null;
    },
    wait: async () => {},
    progress: (row) => progress.push({ ...row }),
  };
  const ctrl = new AbortController();
  const value = await scanCovers(
    songs,
    [["cached", "duplicate"]],
    ctrl.signal,
    work,
  );
  assert.deepEqual(loaded, ["duplicate", "unreadable", "empty", "linked"]);
  assert.deepEqual(value.result, {
    files: 5,
    checked: 5,
    embedded: 1,
    matched: 2,
    unreadable: 1,
  });
  assert.equal(value.fallback.get("duplicate"), "cached");
  assert.equal(progress[0].checked, 1);
  assert.deepEqual(progress.at(-1), value.result);
  const canceled = await scanCovers(songs, [], ctrl.signal, {
    ...work,
    wait: async () => ctrl.abort(),
  });
  assert.equal(canceled, undefined);
  assert.equal(loaded.length, 4);
});
