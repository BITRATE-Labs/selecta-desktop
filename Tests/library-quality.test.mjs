import test from "node:test";
import assert from "node:assert/strict";
import { checkCredits } from "../src/credit-checks.ts";
import {
  enrich,
  project,
  suggestMissing,
  generation,
} from "../src/enrichment-data.ts";
import { manualCredit, displayed } from "../src/display-credits.ts";
import { titleParts } from "../src/track-columns.ts";
import { countTrack, emptyHealth } from "../src/library-health.ts";
import { libraryReport, validLibraryReport } from "../src/library-report.ts";

const base = {
  id: "x",
  path: "private folder/sound.flac",
  title: "Low Tide (After Midnight)",
  artist: "Example",
};
const version = {
  decision: "complete",
  mix: "After Midnight",
  baseTitle: "Low Tide",
  confidence: 0.99,
};
const reply =
  (args = {}) =>
  async () =>
    JSON.stringify({ ...version, ...args });

test("a supported on-device version boundary changes styling only, never the song or its serialized metadata", async () => {
  const row = await suggestMissing(base, undefined, reply());
  const view = project(base, row);
  assert.deepEqual(titleParts(view), {
    title: "Low Tide",
    versions: ["After Midnight"],
    detail: " (After Midnight)",
  });
  assert.equal(JSON.stringify(view), JSON.stringify(base));
  assert.equal(displayed(view).title, base.title);
  assert.equal(titleParts(project(manualCredit(base), row)).title, base.title);
  assert.equal(titleParts(base).title, base.title);
  const revised = { ...base, title: "Low Tide (Another Night)" };
  const refresh = enrich(revised, new Map(), new Date().toISOString(), row);
  assert.equal(refresh.model, undefined);
  assert.equal(titleParts(project(revised, refresh)).title, revised.title);
});
test("a model cannot invent an edition, remove a featured artist, or override a tag", async () => {
  for (const data of [
    { decision: "research" },
    { decision: "uncertain" },
    { confidence: 0.92 },
    { mix: "Short Cut" },
    { baseTitle: "Another Song" },
    { mix: "Midnight" },
  ]) {
    const row = await suggestMissing(base, undefined, reply(data));
    assert.equal(row.model.versionLabel, undefined);
  }
  for (const song of [
    { ...base, title: "Low Tide (feat. Example)" },
    { ...base, meta: { Mix: "Other" } },
  ]) {
    const row = await suggestMissing(
      song,
      undefined,
      reply({ mix: song.meta ? version.mix : "feat. Example" }),
    );
    assert.equal(row.model.versionLabel, undefined);
  }
});

function runner(ctrl) {
  const rows = new Map();
  const events = [];
  const work = {
    current: (key) => rows.get(key),
    accept: (song, key, row) => rows.set(key, row),
    persist: async () => {
      events.push("saved");
    },
    ready: () => true,
    wait: async () => {},
  };
  const model = {
    availability: async () => "available",
    create: async () => {
      events.push("create");
      return {
        prompt: async (input, { signal }) => {
          assert.ok(!input.includes("private folder"));
          assert.equal(signal, ctrl.signal);
          events.push("prompt");
          return reply()();
        },
        destroy() {
          events.push("destroy");
        },
      };
    },
  };
  return { rows, events, work, model };
}

test("automatic checks skip private and offered rows, respect busy periods, never download and never repeat a cached review", async () => {
  const ctrl = new AbortController();
  const { rows, events, work, model } = runner(ctrl);
  const songs = [
    base,
    ...[
      "privateTrack",
      "privateList",
      "inheritedLock",
      "vaultEntry",
      "friendPlay",
      "remote",
      "unavailable",
      "roomContribution",
      "away",
    ].map((key) => ({ ...base, id: key, [key]: true })),
  ];
  await checkCredits(songs, ctrl.signal, work, {
    ...model,
    availability: async () => "downloadable",
  });
  assert.deepEqual(events, []);
  let active = false;
  work.ready = () => active;
  work.wait = async (busy) => {
    assert.ok(busy);
    active = true;
  };
  await checkCredits(songs, ctrl.signal, work, model);
  assert.deepEqual([...rows.keys()], [base.id]);
  await checkCredits(songs, ctrl.signal, work, model);
  assert.deepEqual(events, ["create", "prompt", "destroy", "saved"]);
});
test("aborting while a model starts releases it and cannot commit stale credits", async () => {
  const ctrl = new AbortController();
  const { rows, events, work, model } = runner(ctrl);
  const create = model.create;
  model.create = () => {
    ctrl.abort();
    return create();
  };
  await assert.rejects(checkCredits([base], ctrl.signal, work, model), {
    name: "AbortError",
  });
  assert.deepEqual(events, ["create", "destroy"]);
  assert.equal(rows.size, 0);
});

test("coverage distinguishes title cleanup, named versions and plain labels and exports only bounded totals", () => {
  const stats = emptyHealth();
  const raw = { ...base, title: "Example - Low Tide (Original Mix)" };
  const row = enrich(raw, new Map(), new Date().toISOString());
  countTrack(stats, raw, project(raw, row), false);
  const versioned = { ...base, title: "Low Tide (Club Remix)" };
  countTrack(stats, versioned, versioned, true);
  for (const key of [
    "remote",
    "away",
    "unavailable",
    "roomContribution",
    "friendPlay",
    "vaultEntry",
  ])
    countTrack(stats, { ...raw, [key]: true }, raw, false);
  assert.deepEqual(stats, {
    tracks: 2,
    credits_cleaned: 1,
    artist_missing_before: 0,
    artist_missing_after: 0,
    artist_repeated_before: 1,
    artist_repeated_after: 0,
    versions_labeled: 1,
    plain_mixes_hidden: 1,
    model_checked: 1,
  });
  const report = libraryReport(
    stats,
    { files: 2, checked: 2, embedded: 1, matched: 1, unreadable: 0 },
    generation,
  );
  assert.ok(validLibraryReport(report));
  assert.ok(Object.values(report).every(Number.isSafeInteger));
  for (const edit of [
    { title: "Low Tide" },
    { artist_missing_before: "name" },
    { artwork_failed: 1 },
    { tracks: 1 },
    { rules_version: 0 },
    { credits_cleaned: -1 },
    { model_checked: 1.1 },
    { artwork_files: 3 },
    { artist_missing_after: NaN },
  ])
    assert.equal(validLibraryReport({ ...report, ...edit }), false);
});
