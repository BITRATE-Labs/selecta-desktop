import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as nextTurn } from "node:timers/promises";
import {
  pauseChecks,
  syncTransfer,
  transferNote,
  transferLabel,
} from "../src/sync-pause.ts";
import { emptyPlan, reconcile } from "../src/vault-work.ts";
import { readVault } from "../src/selecta-data.ts";
import { vaultRows } from "../src/vault-rows.ts";

const hash = (n) => n.toString(16).padStart(64, "0");
const file = (n, more = {}) => ({ id: hash(n), ...more });
const remote = (n, more = {}) =>
  file(n, {
    entry: "e" + n,
    file: "f" + n,
    name: "Test Artist - Sample " + n + " (Extended Mix).wav",
    size: 9000,
    here: false,
    ...more,
  });
function dry(songs, entries = []) {
  const jobs = [],
    edits = [],
    lists = [],
    skips = [],
    looks = { count: 0 };
  const ctl = new globalThis.AbortController();
  const shelf = { complete: true, folders: [{ owner: null, entries }] };
  const work = {
    signal: ctl.signal,
    message: () => {},
    change: async (edit) => edits.push(edit),
    read: async () => ({ songs, demos: [hash(8)], practice: [hash(9)] }),
    list: async () => (looks.count++, shelf),
    resolve: async (id) => (id === "rb:1" ? hash(1) : ""),
    transfer: async (job) => {
      jobs.push(job);
      for (const id of job.ids ?? [])
        entries.push(remote(parseInt(id, 16), { here: true }));
      for (const row of entries)
        if (job.entries?.includes(row.entry)) row.here = true;
      return {
        transfers: (job.ids ?? job.entries).map((key) => ({
          key,
          step: "done",
        })),
      };
    },
    lists: () => ["a", "b", "c"].map((key) => ({ key, ids: [] })),
    follow: async (keys) => {
      lists.push(...keys);
      return { skipped: [], uploaded: false };
    },
    skipped: (rows) => skips.push(rows),
  };
  return { jobs, lists, edits, work, shelf, ctl, skips, looks };
}
test("Vault displays eligible files in this batch separately from tracks to check", async () => {
  const { work, jobs } = dry(
    Array.from({ length: 8524 }, (_, i) => file(i + 100)),
  );
  const batches = [];
  const transfer = work.transfer;
  work.transfer = (job, batch) => {
    batches.push(batch);
    return transfer(job);
  };
  await reconcile({ ...emptyPlan, whole: true }, work);
  assert.equal(batches.length, 18);
  assert.equal(jobs[17].ids.length, 24);
  assert.deepEqual(batches[0], {
    up: true,
    number: 1,
    total: 18,
    candidates: 8524,
  });
  assert.equal(
    transferLabel(batches[17]),
    "Uploading to Vault · Batch 18 of 18",
  );
  const transfers = Array.from({ length: 486 }, (_, i) => ({
    step: i < 126 ? "done" : i === 126 ? "working" : "waiting",
    up: true,
    size: 100,
    done: 35,
  }));
  const summary = transferNote({ transfers }, batches[0]);
  assert.equal(
    summary,
    "Uploading to Vault · Batch 1 of 18 · 126 of 486 files complete · 35% of current file",
  );
  assert.equal(
    summary,
    transferLabel(batches[0], {
      count: 486,
      complete: 126,
      failed: 0,
      currentSize: 100,
      currentBytes: 35,
    }),
  );
  transfers[0].step = "failed";
  assert.match(
    transferNote({ transfers }, batches[0]),
    /125 of 486 files complete · 1 failed/,
  );
});

test("whole library includes loose files exactly once and skips private or borrowed sources and examples", async () => {
  const x = dry(
    [
      file(1),
      file(1),
      { id: "rb:1" },
      file(2, { privateTrack: true }),
      file(3, { privateList: true }),
      file(4, { away: "somewhere" }),
      file(5, { remote: true }),
      file(6, { unavailable: "Gone" }),
      file(7, { inheritedLock: true }),
      file(8),
      file(9),
      file(10),
      file(11),
      { id: "ref:service:3" },
    ],
    [remote(11)],
  );
  const plan = { ...emptyPlan, whole: true };
  await reconcile(plan, x.work);
  assert.deepEqual(x.jobs, [{ op: "keep", ids: [hash(1), hash(10)] }]);
  assert.deepEqual(x.lists, ["a", "b", "c"]);
  await reconcile(plan, x.work);
  assert.equal(x.jobs.length, 1);
});
test("a selection can resume partially in either direction and keeps its exact playlist subset", async () => {
  const x = dry(
    [file(1), file(2), file(3)],
    [remote(1), remote(4), remote(5, { here: true })],
  );
  const plan = {
    ...emptyPlan,
    uploads: [hash(1), hash(2)],
    downloads: ["e4", "e5"],
    playlists: ["b", "c"],
  };
  await reconcile(plan, x.work);
  assert.deepEqual(x.jobs, [
    { op: "get", entries: ["e4"] },
    { op: "keep", ids: [hash(2)] },
  ]);
  assert.deepEqual(x.edits, [
    { downloaded: ["e4", "e5"] },
    { uploaded: plan.uploads },
  ]);
  assert.deepEqual(x.lists, ["b", "c"]);
});
test("pausing or switching accounts cancels pending writes; an incomplete listing never marks a transfer finished", async () => {
  const x = dry([file(1)]);
  const plan = { ...emptyPlan, uploads: [hash(1)] };
  await reconcile({ ...plan, paused: true }, x.work);
  assert.deepEqual(x.jobs, []);
  x.work.transfer = async () => ({ transfers: [] });
  x.shelf.complete = false;
  await assert.rejects(reconcile(plan, x.work), /partial list/);
  assert.deepEqual(x.edits, []);
  x.work.read = async () => {
    x.ctl.abort();
    return { songs: [file(1)], demos: [] };
  };
  await assert.rejects(reconcile(plan, x.work), (e) => e.name === "AbortError");
  assert.deepEqual(x.edits, []);
});
test("files left out are named without a problem, and an idle look lists the Vault once", async () => {
  const x = dry([file(1), file(2)]);
  const skipped = [
    { id: hash(1), name: "One", reason: "long" },
    { id: hash(2), name: "Two", reason: "format" },
  ];
  x.work.transfer = async () => ({ transfers: [], skipped });
  // A followed playlist can leave out the same file again.
  x.work.follow = async () => ({ skipped: [skipped[0]], uploaded: false });
  await reconcile({ ...emptyPlan, whole: true }, x.work);
  assert.deepEqual(x.skips, [skipped]);
  assert.deepEqual(x.edits, []);
  assert.equal(x.looks.count, 1);
});
test("a finished upload lists the Vault once more, whoever sent it", async () => {
  const plan = { ...emptyPlan, whole: true };
  const x = dry(Array.from({ length: 1200 }, (_, i) => file(i + 100)));
  await reconcile(plan, x.work);
  assert.deepEqual([x.jobs.length, x.looks.count], [3, 2]);
  const y = dry([file(1)], [remote(1)]);
  y.work.follow = async () => ({ skipped: [], uploaded: true });
  await reconcile(plan, y.work);
  assert.deepEqual([y.jobs.length, y.looks.count], [0, 2]);
});
test("a file that cannot be found is named, and a download that has gone counts as unavailable", async () => {
  const x = dry([{ id: "rb:9", artist: "Ana", title: "Rain" }]);
  const plan = { ...emptyPlan, whole: true, downloads: ["gone"] };
  await assert.rejects(reconcile(plan, x.work), /2 unavailable/);
  assert.deepEqual(x.skips, [
    [{ id: "rb:9", name: "Ana - Rain", reason: "missing" }],
  ]);
});

test("a session pause holds checks between files and preserves the next file", async (t) => {
  t.after(() => pauseChecks(false));
  const x = dry([{ id: "rb:1" }, { id: "rb:2" }]);
  const seen = [];
  x.work.resolve = async (id) => {
    seen.push(id);
    if (seen.length === 1) pauseChecks(true);
    return hash(seen.length);
  };
  const pending = reconcile({ ...emptyPlan, whole: true }, x.work);
  await nextTurn();
  assert.deepEqual(seen, ["rb:1"]);
  assert.deepEqual(x.jobs, []);
  pauseChecks(false);
  await pending;
  assert.deepEqual(seen, ["rb:1", "rb:2"]);
  assert.deepEqual(x.jobs, [{ op: "keep", ids: [hash(1), hash(2)] }]);
});

test("a held queue resumes once, and Stop releases a paused caller without resuming", async (t) => {
  t.after(() => pauseChecks(false));
  const seen = [];
  const job = { op: "get", entries: ["entry"] };
  const send = async (request) => {
    seen.push(request);
    if (request.op === "get") {
      pauseChecks(true);
      return { held: true, running: false, transfers: [{ step: "waiting" }] };
    }
    return { held: false, running: false, transfers: [{ step: "done" }] };
  };
  const controller = new globalThis.AbortController();
  const run = () => syncTransfer(controller.signal, job, send, () => {});
  const pending = run();
  await nextTurn();
  assert.deepEqual(seen, [{ ...job, sync: true }]);
  pauseChecks(false);
  assert.deepEqual((await pending).transfers, [{ step: "done" }]);
  assert.deepEqual(seen[1], { op: "continue_sync" });
  const stopped = run();
  await nextTurn();
  controller.abort();
  await assert.rejects(stopped, { name: "AbortError" });
  pauseChecks(false);
  assert.deepEqual(
    seen.map((r) => r.op),
    ["get", "continue_sync", "get"],
  );
});
test("folders overlap without collapsing different files, the local edit takes precedence and credits parse before download", () => {
  const rows = [
    {
      name: "Shared",
      owner: "member",
      entries: [remote(1, { entry: "shared" }), remote(2)],
    },
    {
      name: "Own",
      owner: null,
      entries: [remote(1), remote(3, { here: true })],
    },
  ];
  const local = new Map([[hash(3), file(3, { title: "Edited" })]]);
  const view = vaultRows(rows, local, "all");
  assert.equal(view.tracks.length, 3);
  assert.equal(view.items.get(hash(1)).vaultEntry, "e1");
  assert.equal(view.items.get(hash(1)).artist, "Test Artist");
  assert.equal(view.items.get(hash(1)).title, "Sample 1 (Extended Mix)");
  assert.equal(view.items.get(hash(3)).title, "Edited");
  assert.equal(vaultRows(rows, local, "here").tracks.length, 1);
  assert.equal(vaultRows(rows, local, "cloud").entries.length, 2);
  assert.equal(
    vaultRows(rows, local, "folder-0").items.get(hash(1)).vaultEntry,
    "shared",
  );
});

test("only a track shared on its own can be taken off the list, before and after a download", () => {
  const shelf = readVault({
    complete: true,
    folders: [
      {
        name: "Shared tracks",
        owner: "Member",
        entries: [
          remote(1, { share: "g1" }),
          remote(2, { share: "g2", here: true }),
          remote(3),
        ],
      },
    ],
  });
  const view = vaultRows(shelf.folders, new Map([[hash(2), file(2)]]), "all");
  assert.deepEqual(
    [1, 2, 3].map((n) => view.items.get(hash(n)).vaultShare),
    ["g1", "g2", undefined],
  );
});

test("Vault rows use library facts for the exact file, without guessing a tempo", () => {
  const credit = {
    artist: "Studio",
    title: "Track (Extended Mix)",
    musicalKey: "7A",
    bpm: 174.25,
    durationMs: 185000,
  };
  const shelf = readVault({
    complete: true,
    folders: [
      {
        name: "Music",
        entries: [remote(1, { credit, name: "123.wav" }), remote(2)],
      },
    ],
  });
  const view = vaultRows(shelf.folders, new Map(), "all");
  const row = view.items.get(hash(1));
  assert.equal(row.title, credit.title);
  assert.equal(row.artist, credit.artist);
  assert.equal(row.key, "7A");
  assert.equal(row.tagged, true);
  assert.equal(row.marks.bpm, 174.25);
  assert.equal(row.meta.TotalTime, "185");
  assert.equal(view.items.get(hash(2)).tagged, false);
});
