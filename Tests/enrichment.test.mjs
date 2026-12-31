import test from "node:test";
import assert from "node:assert/strict";
import { creditOf } from "../src/display-credits.ts";
import {
  catalogHints,
  cleanNames,
  enrich,
  project,
  scanSongs,
  generation,
  modelProposal,
} from "../src/enrichment-data.ts";

const song = {
  id: "local",
  path: "C:/music/example.flac",
  title: "Artist - Music",
  artist: "Artist",
  meta: { Genre: "DnB", Comments: "Style: Liquid" },
  beatport: { id: "100", state: "matched" },
};
const beatport = {
  id: "100",
  release_date: "2026-12-18T06:30:00Z",
  artist: "Artist",
  title: "Music",
  genre: "House",
};
const catalog = (...items) => catalogHints({ sets: { a: { items } } });
const at = "2026-12-22T10:20:30.000Z";

test("derive review suggestions and exact catalogue fields without changing original credits", () => {
  const before = globalThis.structuredClone(song);
  const row = enrich(song, catalog(beatport), at);
  assert.equal(row.fields.title.value, "Music");
  assert.equal(row.fields.title.source, "Local rules");
  assert.equal(row.fields.ReleaseDate.source, "Beatport");
  assert.equal(row.fields.ReleaseDate.value, "2026-12-18");
  assert.equal(row.generatedAt, at);
  assert.equal(row.version, generation);
  const view = project(song, row);
  assert.equal(view.title, song.title);
  assert.equal(view.meta.Genre, "DnB; Liquid");
  assert.equal(view.meta.ReleaseDate, "2026-12-18");
  assert.equal(view.meta.DateAdded, undefined);
  assert.deepEqual(song, before);
});
test("do not substitute playlist dates, partial dates, unverified sources or ambiguous catalogue rows", () => {
  const variants = [
    catalog({ ...beatport, release_date: "2026-02-30" }),
    catalog({ ...beatport, release_date: "2026" }),
    catalog({ ...beatport, id: "200" }),
    catalog(beatport, { ...beatport, release_date: "2020-01-01" }),
  ];
  for (const refs of variants)
    assert.equal(enrich(song, refs, at).fields.ReleaseDate, undefined);
  for (const state of ["missing", "review", "offline", "separate"])
    assert.equal(
      enrich(
        { ...song, beatport: { ...song.beatport, state } },
        catalog(beatport),
        at,
      ).fields.ReleaseDate,
      undefined,
    );
  assert.equal(
    enrich({ ...song, remote: true }, catalog(beatport), at),
    undefined,
  );
});
test("preserve existing dates, supersede stale versions and invalidate changes in sources", () => {
  const original = {
    ...song,
    meta: { ReleaseDate: "2019-02-01", DateAdded: "2025-05-06" },
  };
  const first = enrich(original, catalog(beatport), at);
  assert.equal(first.fields.ReleaseDate, undefined);
  assert.equal(first.fields.DateAdded, undefined);
  const now = "2026-12-23T01:00:00Z";
  assert.equal(enrich(original, catalog(beatport), now, first), first);
  assert.equal(
    enrich(original, catalog(beatport), now, { ...first, version: 0 })
      .generatedAt,
    now,
  );
  assert.notEqual(enrich(song, catalog(beatport), now, first), first);
  const src = enrich(
    {
      ...song,
      source: {
        fields: { ReleaseDate: "2025-06-01", DateAdded: "2025-03-02" },
      },
    },
    catalog(beatport),
    at,
  );
  assert.equal(src.fields.ReleaseDate.value, "2025-06-01");
  assert.equal(src.fields.DateAdded.value, "2025-03-02");
});
test("scan all tracks in bounded batches and stop before processing another batch on cancellation", async () => {
  const rows = Array.from({ length: 109 }, (_, i) => ({
    ...song,
    id: String(i),
  }));
  const progress = [];
  const ac = new globalThis.AbortController();
  const all = await scanSongs(
    rows,
    catalog(beatport),
    new Map(),
    ac.signal,
    (n) => progress.push(n),
    async () => {},
  );
  assert.equal(all.size, 109);
  assert.equal(progress.at(-1), 109);
  assert.ok(progress.length >= 2);
  let slices = 0;
  const partial = await scanSongs(
    rows,
    catalog(beatport),
    new Map(),
    ac.signal,
    () => {
      slices++;
      ac.abort();
    },
    async () => {},
  );
  assert.equal(partial, undefined);
  assert.equal(slices, 1);
});
test("model credits are review-only and never invent factual catalogue data", () => {
  const suggestion = modelProposal(
    {
      title: "Music",
      artist: "A",
      genre: "DnB",
      releaseDate: "2026-02-02",
      energy: 4,
      confidence: 0.95,
    },
    "sample-v1",
    at,
  );
  assert.equal(suggestion.fields.title.value, "Music");
  assert.equal(suggestion.fields.artist.source, "sample-v1");
  assert.equal(suggestion.fields.ReleaseDate, undefined);
  assert.equal(suggestion.fields.energy, undefined);
  assert.equal(project(song, suggestion), song);
  assert.equal(
    modelProposal({ title: "wrong", confidence: 0.3 }, "test", at),
    undefined,
  );
  assert.equal(
    modelProposal({ title: "A\u202e", confidence: 1 }, "test", at),
    undefined,
  );
});
import { measureEnergy, suggestMissing } from "../src/enrichment-data.ts";
import { applyTags } from "../src/local-tags.ts";

test("model sees only basename, a reviewed suggestion survives a rescan but not a source edit", async () => {
  const source = {
    ...song,
    title: "Music",
    artist: "",
    path: "C:/private/secret/Artist_Music.wav",
  };
  let calls = 0;
  const ask = async (prompt) => {
    assert.ok(!prompt.includes("private"));
    assert.ok(prompt.includes("Artist_Music.wav"));
    calls++;
    return JSON.stringify({
      artist: "Artist",
      title: "Invented",
      confidence: 0.96,
    });
  };
  const first = await suggestMissing(source, undefined, ask);
  assert.equal(first.fields.artist.value, "Artist");
  assert.equal(first.fields.title, undefined);
  assert.equal(project(source, first), source);
  const next = enrich(source, catalog(beatport), at, first);
  assert.equal(next.fields.artist.value, "Artist");
  assert.equal(await suggestMissing(source, next, ask), undefined);
  assert.equal(
    enrich({ ...source, artist: "Another" }, catalog(beatport), at, next).fields
      .artist,
    undefined,
  );
  for (const flag of [
    "privateTrack",
    "privateList",
    "inheritedLock",
    "remote",
    "unavailable",
  ])
    assert.equal(
      await suggestMissing({ ...source, [flag]: true }, undefined, ask),
      undefined,
    );
  assert.equal(calls, 1);
  const rejected = await suggestMissing(source, undefined, async () =>
    JSON.stringify({ artist: "Fabrication", confidence: 1 }),
  );
  assert.equal(rejected.fields.artist, undefined);
});

test("a known name survives a closed source, an absent drive and a partial library", async () => {
  const track = (id, artist, title, more) => ({
    id,
    artist,
    title,
    path: "C:/music/" + id + ".flac",
    meta: {},
    ...more,
  });
  const local = track("local", "Artist", "Artist - Music");
  const linked = track("linked", "Other", "Other - Song");
  const scan = (songs, before) =>
    scanSongs(
      songs,
      catalog(),
      before,
      new globalThis.AbortController().signal,
      () => {},
      async () => {},
    );
  const shown = (song, rows) => creditOf(project(song, rows.get(song.id)));
  const all = await scan([local, linked], new Map());
  assert.equal(shown(linked, all).title, "Song");
  // The linked source has not opened yet.
  const partial = await scan([local], all);
  assert.equal(shown(linked, partial).title, "Song");
  assert.equal(partial.get("local"), all.get("local"));
  const away = { ...local, unavailable: "File not found" };
  const offline = await scan([away, linked], partial);
  assert.equal(shown(away, offline).title, "Music");
  // A credit that this library alone would not support stays, but only for
  // the original it was made from.
  const loose = track("loose", "", "Music");
  const known = new Map([
    [
      "loose",
      {
        version: generation,
        generatedAt: at,
        credits: JSON.stringify(["Music", "", "loose.flac", null, null]),
        fields: {
          artist: {
            value: "Artist",
            source: "Local rules",
            confidence: 0.9,
            review: true,
            displaySafe: true,
          },
        },
      },
    ],
  ]);
  const kept = await scan([loose], known);
  assert.equal(shown(loose, kept).artist, "Artist");
  const renamed = { ...loose, title: "Another" };
  assert.equal(shown(renamed, kept).artist, "", "before it is scanned too");
  const changed = await scan([renamed], kept);
  assert.equal(shown(renamed, changed).artist, "");
});
test("saved answers belong to the credits and genre they were made from", () => {
  const row = enrich(song, catalog(beatport), at);
  const title = (track, answer = row) =>
    creditOf(project(track, answer, () => cleanNames(track))).title;
  assert.equal(title(song), "Music");
  // A linked track with a new title is cleaned anew, never shown as before.
  const retitled = { ...song, title: "Artist - Another" };
  assert.equal(title(retitled), "Another");
  assert.equal(title({ ...song, title: "Plain" }), "Plain");
  // And one without a saved answer at once.
  assert.equal(title(retitled, undefined), "Another");
  const labelled = {
    ...row,
    model: {
      credits: JSON.stringify([
        song.title,
        song.artist,
        "example.flac",
        null,
        null,
      ]),
      versionLabel: "VIP",
    },
  };
  assert.equal(creditOf(project(song, labelled)).versionLabel, "VIP");
  assert.equal(creditOf(project(retitled, labelled)).versionLabel, undefined);
  assert.equal(project(song, row).meta.Genre, "DnB; Liquid");
  const typed = { ...song, meta: { ...song.meta, Genre: "House" } };
  assert.equal(project(typed, row).meta.Genre, "House");
});
test("manual edits take precedence over generated styles and energy, native aliases are never guessed", () => {
  const bins = new Uint8Array(4096).fill(100);
  const old = enrich(song, catalog(beatport), at);
  const row = measureEnergy(song, bins, old);
  assert.equal(row.fields.energy.source, "Waveform");
  assert.equal(row.fields.ReleaseDate.value, "2026-12-18");
  assert.equal(
    measureEnergy({ ...song, nativeRow: "other" }, bins, old),
    undefined,
  );
  assert.equal(measureEnergy(song, bins, row), undefined);
  const edit = applyTags(
    project(song, row),
    new Map([[song.id, { genre: "Other", energy: 5 }]]),
  );
  assert.equal(edit.meta.Genre, "Other");
  assert.equal(edit.energy, 5);
});

test("downloaded tracks retain catalogue metadata after their playlist disappears", () => {
  const downloaded = {
    ...song,
    meta: {
      BeatportTag: "100",
      BeatportGenre: "DnB",
      BeatportReleaseDate: "2026-10-23",
    },
  };
  const row = enrich(downloaded, catalog(), at);
  assert.equal(row.fields.Genre.value, "DnB");
  assert.equal(row.fields.ReleaseDate.value, "2026-10-23");
  assert.equal(
    enrich(
      { ...downloaded, beatport: { id: "200", state: "matched" } },
      catalog(),
      at,
    ).fields.ReleaseDate,
    undefined,
  );
});

test("stored Beatport IDs rescue placeholders, keep editions and leave conflicting reports for review", () => {
  const purchased = {
    ...song,
    title: "100.flac",
    artist: "Unknown Artist",
    path: "store/100.flac.flac",
  };
  const released = { ...beatport, title: "Music (Guest Remix)" };
  const result = enrich(purchased, catalog(released), at);
  assert.equal(result.fields.artist.value, "Artist");
  assert.equal(result.fields.title.value, released.title);
  assert.ok(result.fields.title.review);
  assert.equal(project(purchased, result).title, purchased.title);
  assert.equal(
    enrich(purchased, catalog(released, beatport), at).fields.title,
    undefined,
  );
  assert.equal(
    enrich({ ...purchased, title: "Intentional" }, catalog(released), at).fields
      .title,
    undefined,
  );
});
test("the on-device parser can split a filename title but cannot drop the version or invent an artist", async () => {
  const raw = "First, Second _ Sample (Third Remix)";
  const source = { id: "file", title: raw, artist: "", path: raw + ".wav" };
  const ask = async (title, artist = "First, Second") =>
    suggestMissing(source, undefined, async () =>
      JSON.stringify({ artist, title, confidence: 0.99 }),
    );
  const ok = await ask("Sample (Third Remix)");
  assert.equal(ok.fields.artist.value, "First, Second");
  assert.equal(ok.fields.title.value, "Sample (Third Remix)");
  assert.equal((await ask("Sample")).fields.title, undefined);
  assert.equal((await ask("(Third Remix)")).fields.title, undefined);
  assert.equal(
    (await ask("Sample (Third Remix)", "Unknown Act")).fields.artist,
    undefined,
  );
  assert.equal(project(source, ok), source);
});
