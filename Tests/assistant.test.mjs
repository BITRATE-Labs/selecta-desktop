import assert from "node:assert/strict";
import { test } from "node:test";
import {
  reviewKey,
  findings,
  validFindings,
} from "../src/assistant/findings.ts";
import { Directory, visible } from "../src/assistant/library.ts";
import { buildSet, listMixes, recommendTracks } from "../src/assistant/sets.ts";
import { connections } from "../src/assistant/rehearsals.ts";
import {
  exchange,
  runTurn,
  Declined,
  displayCards,
  stepIssue,
} from "../src/assistant/turn.ts";
import { readable } from "../src/assistant/permissions.ts";
import { Guidance } from "../src/assistant/input.ts";
import { compareDrops, groupStart } from "../src/assistant/timing.ts";
import {
  beforeDrop,
  markerChange,
  placeDrop,
  windows,
} from "../src/assistant/audio.ts";
import { Changes } from "../src/assistant/events.ts";
import { evaluation, grade } from "../src/assistant/eval.ts";
import { saveTagEdits, readTags } from "../src/local-tags.ts";
const hz = 48000;
function song(n, extra = {}) {
  const id = String(n).padStart(6, "0");
  return {
    id,
    title: "Exercise " + n,
    artist: "Test act " + n,
    key: "8A",
    marks: { grid: 0, bpm: 174, cue: 0, drop: 60 * hz },
    tagged: true,
    path: "hidden-location",
    meta: { Genre: "Drum & Bass", TotalTime: "200" },
    phrases: [{ kind: "drop", origin: "detected", at: (60 + n) * hz }],
    ...extra,
  };
}
function library(songs, playlists = [], catalog = {}) {
  const lib = { songs, catalog: { playlists, ...catalog } };
  const index = visible({
    lib,
    rows: new Map(songs.map((t) => [t.id, t])),
    lists: new Map(playlists.map((l) => [l.key, l])),
  });
  return new Directory(() => index);
}
test("find tracks across accents, BPM, DnB, tags, version words and key without disclosing private rows", () => {
  const list = [
    song(0, { title: "Étude (Club Edit)", tags: [{ name: "Bounce" }] }),
    song(1, { title: "Etude", key: "3A" }),
    song(2, { title: "Etude", friendPlay: {} }),
    song(3, { remote: true }),
    song(4, { room_row: "row" }),
    song(5, { privateTrack: true }),
    song(6, { inheritedLock: true }),
    song(7, { privateList: true }),
    song(8, { supplier: "visitor" }),
    song(9, { away: "dj" }),
    song(10),
    song(11),
    song(12),
    song(13, { unavailable: "missing" }),
    song(14, { title: "Public https://example.invalid/secret" }),
  ];
  const dir = library(list, [], {
    private_tracks: [list[10].id],
    private_from: { [list[11].id]: "another" },
    lock_sources: { [list[12].id]: "track" },
  });
  const result = dir.search({
    query: "club etude",
    artist: "act 0",
    minBpm: 173,
    maxBpm: 175,
    genre: "DnB",
    tag: "Bounce",
    key: "8A",
  });
  assert.equal(result.total, 1);
  assert.equal(result.rows[0].title, "Étude (Club Edit)");
  const all = dir.search({});
  // The DJ's own playlist row that a friend's copy fills is theirs to find.
  assert.equal(all.total, 5);
  assert.equal(dir.search({ playable: false }).total, 2);
  const text = JSON.stringify(all);
  for (const secret of ["hidden-location", "secret", list[0].id])
    assert.ok(!text.includes(secret));
  assert.throws(() => dir.track(list[0].id));
  assert.deepEqual(dir.cards(["t1", "t1", "bogus"]), [list[0].id]);
  assert.throws(() => dir.search({ minBpm: 200, maxBpm: 100 }));
  assert.throws(() => dir.search({ sortBy: "title" }));
});
test("rank full names and whole words ahead of substrings before limiting results", () => {
  const names = [
    song(0, { title: "Moonlight", artist: "Samples", sourcePlays: 80 }),
    song(1, { title: "Blue Moon", artist: "Sample Club" }),
    song(2, { title: "Moon (Dub)", artist: "Example" }),
    song(3, { title: "Móon", artist: "Sample" }),
  ];
  const dir = library(names);
  for (const fields of [{ title: "moon" }, { query: "moon" }]) {
    const first = dir.search({ ...fields, limit: 1 });
    assert.equal(first.total, 4);
    assert.equal(first.rows[0].title, "Móon");
    const rest = dir.search({ ...fields, offset: first.next });
    assert.deepEqual(
      rest.rows.map((s) => s.title),
      ["Moon (Dub)", "Blue Moon", "Moonlight"],
    );
  }
  const artists = dir.search({ artist: "sample" });
  assert.deepEqual(
    artists.rows.map((s) => s.artist),
    ["Sample", "Sample Club", "Samples"],
  );
  assert.equal(dir.search({ title: "moon", sort: "plays" }).rows[0].plays, 80);
  assert.equal(dir.search({}).rows[0].title, "Moonlight");
});
test("track filters combine play history, energy, album and label, and hiding a copy covers Vault IDs", () => {
  const first = song(1, {
    recordingId: "work",
    energy: 4,
    sourcePlays: 11,
    meta: { Album: "Café", Label: "Fixture Audio" },
  });
  const second = song(2, { energy: 3, recordingPlays: 7 });
  const last = song(3, { privateTrack: true, fileId: "locked-file" });
  const index = library([first, second, last, song(4)], [], {
    native_ids: { [last.id]: { id: "linked-file" } },
  });
  const taste = {
    played: new Set([first.id]),
    history: { practiced: new Set([first.id]), performed: new Set(["work"]) },
  };
  assert.deepEqual(
    index
      .search(
        {
          history: "performed",
          minEnergy: 4,
          minPlays: 11,
          album: "cafe",
          label: "audio",
        },
        taste,
      )
      .rows.map((t) => t.plays),
    [11],
  );
  assert.equal(index.search({ history: "practiced" }, taste).total, 1);
  assert.equal(index.search({ history: "this_set" }, taste).total, 1);
  assert.equal(
    index.search({ history: "not_this_set", maxEnergy: 4 }, taste).total,
    1,
  );
  assert.deepEqual(
    index
      .search({ history: "not_performed", sort: "least_played" }, taste)
      .rows.map((t) => t.plays),
    [0, 7],
  );
  assert.throws(() => index.search({ history: "performed" }));
  assert.throws(() => index.search({ minEnergy: 5, maxEnergy: 3 }));
  for (const id of [last.id, "linked-file", "locked-file"])
    assert.equal(index.read().permitted(id), false);
});
test("locked library entries cover exact file handles regardless of alias order", () => {
  const restricted = song(1, { fileId: "private-file" });
  const sameFile = song(2, { fileId: "private-file" });
  const unrelated = song(3, {
    title: restricted.title,
    artist: restricted.artist,
  });
  const list = { key: "private", name: "Private", ids: [restricted.id] };
  for (const protection of [
    { private_lists: [list.key] },
    {
      private_lists: ["folder"],
      additions: [{ key: "folder", rows: [{ id: restricted.id }] }],
    },
    { private_tracks: [restricted.id] },
    { private_from: { [restricted.id]: list.key } },
    { lock_sources: { [restricted.id]: "track" } },
  ]) {
    const dir = library([sameFile, unrelated, restricted], [list], {
      ...protection,
      native_ids: {
        [sameFile.id]: { id: "exact-id" },
        [restricted.id]: { id: "exact-id" },
      },
    });
    const index = dir.read();
    for (const id of [restricted.id, sameFile.id, "exact-id", "private-file"])
      assert.equal(index.permitted(id), false, id);
    assert.deepEqual(index.songs(), [unrelated]);
  }
});

test("folder browsing includes group names and pages beyond the first forty", () => {
  const folders = Array.from({ length: 46 }, (_, i) => ({
    key: "test" + i,
    name: "Group " + i,
  }));
  const index = library(
    [song(0)],
    [
      {
        key: "session",
        folder: [],
        group: folders[42].key,
        ids: [],
        name: "Session",
      },
    ],
    { folders },
  );
  assert.equal(index.browse({ query: "Group 42" }).rows[0].folder, "Group 42");
  assert.equal(index.browse({ foldersOnly: true, offset: 40 }).rows.length, 6);
});
test("playlist positions keep duplicates and unavailable entries, and paginate without exposing a locked list", () => {
  const a = song(0),
    b = song(1);
  const index = library(
    [a, b],
    [
      {
        key: "mine",
        name: "Tests",
        folder: ["Set"],
        ids: [a.id, b.id, a.id, "unknown"],
      },
      { key: "other", name: "Hidden", folder: [], ids: [b.id] },
    ],
    { private_lists: ["other"] },
  );
  assert.deepEqual(
    index.browse({ query: "set" }).rows.map((l) => l.name),
    ["Tests"],
  );
  const page = index.contents({ playlist: "p1", limit: 2 });
  assert.equal(page.total, 4);
  assert.equal(page.rows[1].unavailable, true);
  const next = index.contents({ playlist: "p1", offset: page.next });
  assert.equal(next.rows[0].position, 3);
  assert.equal(next.rows[0].id, page.rows[0].id);
  assert.throws(() => index.contents({ playlist: "other" }));
  assert.equal(index.search({ playlist: "p1" }).total, 2);
});
test("a saved mix reports both source points separately from Smart Snap suggestions", () => {
  const a = song(0),
    b = song(1),
    c = song(2);
  const dir = library([a, b, c]);
  const t = dir.describe(a);
  const { rows } = recommendTracks(
    dir,
    { track: t.id },
    {
      groups: [
        [
          { id: a.id, at: 34 * hz },
          { id: b.id, at: 50 * hz },
        ],
      ],
    },
  );
  const pair = rows.find((r) => r.title === b.title);
  assert.ok(pair.reason);
  assert.equal(pair.mixMarks[0].source, 34);
  assert.equal(pair.mixMarks[0].target, 50);
  assert.deepEqual(pair.dropSuggestion, { source: 60, target: 61 });
  assert.ok(!rows.find((r) => r.title === c.title).mixMarks);
  assert.ok(!rows.some((r) => r.id === t.id));
});
test("Ask lists saved mixes with their tracks, points, time and star", () => {
  const rows = [song(0), song(1), song(2), song(3, { privateTrack: true })];
  const dir = library(rows);
  const when = Date.UTC(2026, 11, 30);
  const star = [0, 1].map((n) => ({
    id: rows[n].id,
    at: (30 + n) * hz,
    when,
    favorite: true,
  }));
  const old = [
    { id: rows[0].id, at: 0 },
    { id: rows[2].id, at: 9 * hz, offMaster: true },
    { id: rows[3].id, at: 9 * hz },
  ];
  const groups = [old, star, [{ id: rows[3].id, at: 0, favorite: true }]];
  const list = (args) => listMixes(dir, { action: "list", ...args }, groups);
  const all = list({});
  assert.deepEqual(
    all.rows.map((r) => [r.favorite, r.when, r.tracks.map((t) => t.at)]),
    [
      [false, undefined, [0, 9]],
      [true, "2026-12-30T00:00:00.000Z", [30, 31]],
    ],
  );
  assert.equal(all.rows[0].tracks[1].offMaster, true);
  assert.deepEqual(list({ favorite: true }).rows, [all.rows[1]]);
  const third = all.rows[0].tracks[1].id;
  assert.deepEqual(list({ track: third }).rows, [all.rows[0]]);
  // The same mix keeps its name after the star changes.
  const plain = star.map((p) => ({ ...p, favorite: undefined }));
  assert.equal(
    listMixes(dir, { action: "list" }, [plain]).rows[0].mix,
    all.rows[1].mix,
  );
  const { rows: picks } = recommendTracks(
    dir,
    { track: all.rows[1].tracks[0].id },
    { groups },
  );
  assert.equal(picks[0].title, rows[1].title);
  assert.equal(picks[0].mixMarks[0].favorite, true);
  assert.equal(readable("mixes", { action: "list" }), true);
  assert.equal(readable("mixes", { action: "favorite" }), false);
});
test("a set draft uses distinct playable recordings and honors exclusions", () => {
  const rows = Array.from({ length: 45 }, (_, i) =>
    song(i, {
      artist: i < 5 ? "Seed" : "Guest " + i,
      recordingId: "version" + (i >> 1),
    }),
  );
  const dir = library(rows);
  const avoid = dir.describe(rows[0]).id;
  const result = buildSet(
    dir,
    { theme: "Seed", count: 12, exclude: [avoid], genre: "D&B" },
    { groups: [] },
  );
  const keys = result.rows.map((r) => dir.track(r.id).recordingId);
  assert.equal(new Set(keys).size, 12);
  assert.ok(!keys.includes("version0"));
  assert.ok(result.rows.every((r) => r.reason));
  assert.throws(() =>
    buildSet(dir, { count: 12, theme: "Unknown" }, { groups: [] }),
  );
  assert.throws(() =>
    buildSet(dir, { count: 101, theme: "Seed" }, { groups: [] }),
  );
});
test("set drafts favor recent runs, keep edits distinct and show the right mix", () => {
  const lead = song(0, { artist: "Anchor" });
  const neighbor = song(3, { title: "Exercise 3", sourcePlays: 1 });
  const copy = song(4, {
    artist: neighbor.artist,
    title: "Exercise 3 (Original Mix)",
  });
  const vip = song(5, {
    artist: neighbor.artist,
    title: "Exercise 3",
    meta: { Mix: "VIP" },
  });
  const dir = library([lead, copy, vip, neighbor, song(9)]);
  const day = 86400000;
  const taste = {
    groups: [],
    sessions: [
      { started: day, ids: [lead.id, song(9).id] },
      { started: 100 * day, ids: [lead.id, neighbor.id, vip.id] },
    ],
  };
  const draft = buildSet(dir, { count: 3, theme: "Anchor" }, taste);
  assert.deepEqual(dir.cards(draft.rows.map((t) => t.id)), [
    lead.id,
    neighbor.id,
    vip.id,
  ]);
  assert.equal(draft.rows[1].loadDays, 1);
  assert.equal(draft.rows[1].loadedNearTheme, true);
  assert.equal(draft.rows[2].title, "Exercise 3 (VIP)");
  assert.equal(dir.search({ title: "Exercise 3 VIP" }).total, 1);
  assert.equal(buildSet(dir, { count: 5, theme: "Anchor" }, taste).count, 4);
});

test("session evidence counts a day once and never joins across a gap or a private song", () => {
  const lead = song(0),
    next = song(1),
    hidden = song(2, { privateTrack: true });
  const dir = library([lead, next, hidden]);
  const rows = [
    { started: 7, ids: [lead.id, hidden.id, next.id, lead.id, null, next.id] },
  ];
  const evidence = connections(dir, rows, [lead, next], new Set([lead.id]), "");
  assert.equal(evidence.get(lead.id).days, 1);
  assert.equal(evidence.get(lead.id).next.has(next.id), false);
  assert.equal(evidence.get(next.id).next.has(lead.id), true);
  assert.equal(evidence.has(hidden.id), false);
  assert.deepEqual(
    connections(dir, [...rows, ...rows], [lead, next], new Set([lead.id]), ""),
    evidence,
  );
});

test("provider history supports a unique playable copy but cannot replace a selected file", () => {
  const seed = song(1, { artist: "Anchor" });
  const linked = song(2, { beatport: { id: "12345", state: "matched" } });
  const provider = song(3, {
    id: "rb:3",
    path: "",
    unavailable: "Stream",
    meta: { BeatportID: "12345" },
  });
  const hand = song(4, { artist: "Exercise", title: "Variant" });
  const other = song(5, {
    path: "",
    artist: "Exercise",
    title: "Variant (Original Mix)",
  });
  const rows = [seed, linked, provider, hand, other];
  const list = {
    key: "set",
    name: "Anchor prep",
    folder: [],
    ids: [seed.id, provider.id],
  };
  const dir = library(rows, [list]);
  const sessions = [{ started: 1, ids: [seed.id, provider.id, other.id] }];
  const evidence = connections(
    dir,
    sessions,
    [seed, linked, hand],
    new Set([seed.id]),
    "Anchor",
  );
  assert.equal(evidence.get(linked.id).playlist, true);
  assert.equal(evidence.get(hand.id).days, 1);
  assert.equal(evidence.has(provider.id), false);
  const twin = song(6, { artist: hand.artist, title: hand.title });
  assert.equal(
    connections(
      dir,
      sessions,
      [seed, linked, hand, twin],
      new Set([seed.id]),
      "",
    ).has(hand.id),
    false,
  );
  const result = buildSet(
    dir,
    { theme: "Anchor", count: 3 },
    { groups: [], sessions },
  );
  assert.ok(result.rows.every((r) => r.playable));
  assert.ok(!dir.cards(result.rows.map((r) => r.id)).includes(provider.id));
});

function file() {
  const song0 = song(0, {
    phrases: [
      { kind: "build", at: 37 * hz, origin: "detected" },
      { kind: "drop", at: 60 * hz, origin: "detected", bass_at: 62 * hz },
    ],
  });
  return {
    song: song0,
    deck: { id: song0.id, length: 190 * hz, marks: song0.marks },
  };
}
test("a marker review belongs to one recording, grid, section and bass hit", () => {
  const { deck, song } = file();
  const point = song.phrases[1];
  const key = reviewKey(deck, point);
  const review = {
    key,
    track: song.title,
    kind: point.kind,
    at: 60,
    evidence: "Kick enters.",
  };
  const row = { ...exchange("Check the drop"), reviews: [review] };
  assert.ok(validFindings(row.reviews));
  assert.equal(validFindings([{ ...review, at: NaN }]), false);
  assert.equal(validFindings([{ ...review, key: null }]), false);
  assert.equal(validFindings(Array(193).fill(review)), false);
  assert.equal(validFindings([null]), false);
  const seen = findings([row]);
  assert.equal(seen.get(reviewKey(deck, { ...point })), review.evidence);
  for (const change of [
    { at: point.at + 1 },
    { kind: "break" },
    { bass_at: point.bass_at + 1 },
    { bass_at: null },
  ])
    assert.equal(seen.has(reviewKey(deck, { ...point, ...change })), false);
  for (const change of [
    { id: "other" },
    { length: deck.length - 1 },
    { marks: { ...deck.marks, bpm: 173 } },
    { marks: { ...deck.marks, grid: 22 } },
  ])
    assert.equal(seen.has(reviewKey({ ...deck, ...change }, point)), false);
  const rejected = { ...row, feedback: { helpful: false } };
  assert.equal(findings([row, rejected]).size, 0);
  assert.equal(findings([rejected, row]).get(key), review.evidence);
  assert.equal(findings([]).size, 0);
});
test("listen across both points before a marker correction, preserving bass delay", () => {
  const data = file(),
    id = data.song.id;
  const clips = windows(id, data.deck.length, {
    starts: [54, 110, 187],
    duration: 10,
  });
  assert.equal(clips[2].length, 3 * hz);
  const request = {
    action: "move",
    at: 60,
    to: 115,
    evidence: "A stronger downbeat in the second passage",
  };
  assert.throws(() => markerChange(data, request, clips.slice(0, 1)), /Listen/);
  assert.throws(
    () =>
      markerChange(
        data,
        request,
        clips.map((c) => ({ ...c, id: "another" })),
      ),
    /Listen/,
  );
  const edit = markerChange(data, request, clips);
  assert.equal(edit.next.bass_at, 117 * hz);
  assert.equal(edit.primary, true);
  assert.throws(() =>
    windows(id, data.deck.length, { starts: [1, 2, 3, 4, 5] }),
  );
  assert.throws(() => windows(id, data.deck.length, { starts: [189.5] }));
  assert.throws(() =>
    windows(id, data.deck.length, { starts: [0], duration: 13 }),
  );
  assert.throws(
    () => markerChange(data, { ...request, at: 70 }, clips),
    /exact/,
  );
});
test("stage before a drop using the actual analyzed phrase and refuse insufficient lead-in", () => {
  const data = file();
  assert.equal(beforeDrop(data, 1), 37 * hz);
  assert.equal(beforeDrop(data, 0), 60 * hz);
  assert.throws(() => beforeDrop(data, 4), /lead-in/);
  assert.throws(
    () => beforeDrop({ ...data, deck: { ...data.deck, has_grid: false } }, 1),
    /beatgrid/,
  );
});
test("desk changes ignore ticks and repeat fader opens, and are consumed once", () => {
  const events = new Changes();
  const s = {
    decks: [{ master: false }],
    room: "solo",
    auto: false,
    lists: new Map(),
    settings: "same",
  };
  events.observe(s);
  events.observe({ ...s, decks: [{ id: "a", master: false }] });
  events.observe({ ...s, decks: [{ id: "a", master: true }] });
  events.observe({ ...s, decks: [{ id: "a", master: false }] });
  events.observe({ ...s, decks: [{ id: "a", master: true }] });
  events.observe({
    ...s,
    lists: new Map([["test", 1]]),
    room: "connected",
    auto: true,
  });
  const seen = events.take();
  assert.equal(seen.filter((e) => e.includes("first reached")).length, 1);
  for (const word of [
    "loaded",
    "ejected",
    "1 playlist entry added",
    "connected",
    "Auto Mix",
  ])
    assert.ok(seen.some((e) => e.includes(word)));
  assert.deepEqual(events.take(), []);
  events.observe(s);
  assert.ok(events.take().includes("1 playlist entry removed"));
});
test("invalid batch tags never partially persist", () => {
  let disk = null,
    writes = 0;
  const store = {
    getItem: () => disk,
    setItem: (_, value) => {
      disk = value;
      writes++;
    },
  };
  const valid = { song: song(1), patch: { genre: "Jungle" } };
  assert.throws(() =>
    saveTagEdits(store, [valid, { song: song(2), patch: { energy: 9 } }]),
  );
  assert.equal(writes, 0);
  saveTagEdits(store, [valid, { song: song(2), patch: { energy: 4 } }]);
  assert.equal(writes, 1);
  assert.equal(readTags(store).size, 2);
});
function session(steps) {
  const requests = [],
    songs = [song(0), song(1)];
  const dir = library(songs);
  const controller = new globalThis.AbortController();
  return {
    requests,
    controller,
    host: {
      dir,
      signal: controller.signal,
      desk: () => ({ decks: [] }),
      taste: () => ({ groups: [] }),
      position: () => 0,
      progress: () => {},
      step: async ({ context, clips }) => {
        requests.push({
          body: JSON.parse(context),
          clips,
          length: context.length,
        });
        return steps.shift();
      },
      propose: () => {
        throw new Declined();
      },
      perform: () => {
        throw Error("unexpected action");
      },
    },
  };
}
test("promote an existing phrase at the exact frame and keep the original drop with its delayed bass", () => {
  const f = file();
  const original = f.song.phrases[1];
  const earlier = Math.round(original.at - (64 * 60 * hz) / 174) - 1;
  const existing = { at: earlier, kind: "phrase", origin: "detected" };
  f.song.phrases.splice(1, 0, existing);
  f.song.primary_drop = original.at;
  const change = placeDrop(f, { action: "add", by: -1, unit: "phrase" });
  assert.equal(change.row, existing);
  assert.equal(change.kept, original);
  assert.equal(change.reviewed, false);
  assert.deepEqual(change.next, {
    at: earlier,
    kind: "drop",
    origin: "manual",
  });
  const add = (a) => placeDrop(f, { action: "add", ...a });
  assert.equal(add({ at: earlier / hz + 0.005 }).next.at, earlier);
  assert.throws(() => add({ at: 37 }), /named section/);
  assert.throws(() => add({ at: 61 }), /overlaps/);
  assert.throws(() => add({ at: 98, by: 1 }), /either/);
  assert.throws(() => add({ by: -3, unit: "phrase" }), /outside/);
  assert.throws(() => add({ by: 0 }), /zero/);
  const manual = markerChange(
    f,
    { action: "move", at: 60, to: 70, basis: "manual" },
    [],
  );
  assert.equal(manual.reviewed, false);
  assert.equal(manual.next.bass_at, 72 * hz);
  assert.throws(
    () => markerChange(f, { action: "verify", at: 60, basis: "manual" }, []),
    /evidence/,
  );
});

test("a short intro joins later and every drop still lands together", () => {
  // At 120 BPM a beat is half a second and a phrase 32 seconds.
  const deck = (n, beats, bpm = 120) => ({
    deck: n,
    drop: beats * 0.5 * hz * (120 / bpm),
    sourceBpm: bpm,
    tempo: 120,
  });
  const quad = [deck(1, 128), deck(2, 32), deck(3, 64), deck(4, 80, 60)];
  const plan = groupStart(quad, 1);
  assert.equal(plan.leadBeats, 64);
  assert.equal(plan.shortened, false);
  assert.deepEqual(
    plan.rows.map((r) => r.lateBeats),
    [0, 32, 0, 0],
  );
  // From its own start each track needs lead minus late to reach its drop.
  for (const [n, r] of plan.rows.entries()) {
    const speed = quad[n].tempo / quad[n].sourceBpm;
    const beats = (r.drop - r.position) / speed / hz / 0.5;
    assert.ok(Math.abs(beats + r.lateBeats - 64) < 0.001, "deck " + r.deck);
    assert.ok(r.position >= 0);
  }
  // Nobody has two phrases: start as early as the longest allows.
  const near = groupStart([deck(1, 90), deck(2, 32)], 2);
  assert.equal(near.leadBeats, 90);
  assert.equal(near.shortened, true);
  assert.deepEqual(
    near.rows.map((r) => [r.position, r.lateBeats]),
    [
      [0, 0],
      [0, 58],
    ],
  );
  // Cueing by hand has a single start, so nobody can join later.
  const cue = groupStart(quad, 1, true);
  assert.equal(cue.leadBeats, 32);
  assert.ok(cue.rows.every((r) => r.lateBeats === 0));
  assert.throws(() => groupStart([deck(1, 64), deck(2, 0)], 1), /Deck 2/);
});

test("compare signed offsets and cue simultaneous drops at different speeds", () => {
  const a = {
    deck: 2,
    position: 48 * hz,
    drop: 80 * hz,
    sourceBpm: 120,
    tempo: 120,
    playing: true,
  };
  const b = {
    deck: 3,
    position: 35 * hz,
    drop: 100 * hz,
    sourceBpm: 60,
    tempo: 120,
    playing: true,
  };
  const diff = compareDrops([a, b]);
  assert.equal(diff[1].laterThanFirstBeats, 1);
  assert.equal(diff[1].laterThanFirstSeconds, 0.5);
  const positions = groupStart([a, b], 1).rows.map((r) => r.position);
  assert.deepEqual(positions, [48 * hz, 36 * hz]);
  assert.equal(
    compareDrops([a, { ...b, position: positions[1] }])[1].laterThanFirstBeats,
    0,
  );
  assert.equal(
    compareDrops([{ ...a, position: 81 * hz }])[0].secondsToDrop,
    -1,
  );
  assert.throws(() => compareDrops([{ ...a, sourceBpm: 0 }]), /tempo/);
});

test("a previous listening request does not allow audio for metadata or history", async () => {
  for (const question of [
    "Review my track list",
    "Show my listening history",
  ]) {
    const { host, requests } = session([
      { tool: "listen", args: { track: "t1", starts: [60] } },
      { reply: "Skipped.", tracks: [] },
    ]);
    host.permission = "auto";
    await runTurn(
      host,
      exchange(question),
      [exchange("Listen to this track")],
      [],
    );
    assert.equal(requests.length, 2);
    assert.equal(
      requests.some(
        (r) =>
          r.clips.length || r.body.tools.listen || r.body.tools.verify_markers,
      ),
      false,
    );
    assert.match(requests.at(-1).body.results[0].result.error, /No listening/);
  }
});

test("ordinary edits cannot send audio, replay seeks or promote passive references to cards", async () => {
  const { host, requests } = session([
    { tool: "search", args: {} },
    { tool: "listen", args: { track: "t1", starts: [60] } },
    { tool: "control", args: { action: "seek", deck: 2, value: 24 } },
    { tool: "control", args: { value: 24, deck: 2, action: "seek" } },
    { reply: "Moved.", tracks: ["t1"] },
  ]);
  const row = exchange("Just cue the second deck without audio");
  let performed = 0;
  host.perform = async (tool) => {
    assert.equal(tool, "control");
    performed++;
    return { result: { moved: true }, receipt: "Moved deck 2" };
  };
  await runTurn(host, row, [], []);
  assert.equal(performed, 1);
  assert.equal(
    requests.some((r) => r.body.tools.listen || r.clips.length),
    false,
  );
  assert.match(requests.at(-1).body.results[1].result.error, /No listening/);
  assert.deepEqual(displayCards(row), []);
  assert.deepEqual(
    displayCards({ ...row, tools: ["search"], actions: [] }),
    row.cards,
  );
  assert.deepEqual(
    displayCards({ ...row, tools: ["inspect"], actions: [] }),
    [],
  );
  assert.deepEqual(displayCards({ ...row, tools: ["show_tracks"] }), row.cards);
});
test("stop at two batches, classify model failures and preserve finished moves", async () => {
  const { host, requests } = session(
    [1, 2, 3]
      .map((n) => ({ tool: "listen", args: { track: "t1", starts: [n * 10] } }))
      .concat({ reply: "OK", tracks: [] }),
  );
  host.perform = async (_, args) => ({
    result: {},
    clips: windows("a", 60 * hz, args),
  });
  await runTurn(host, exchange("Listen to distant passages"), [], []);
  assert.equal(requests.filter((r) => r.clips.length).length, 2);
  assert.equal(requests.at(-1).body.tools.listen, undefined);
  assert.ok(requests.at(-1).body.tools.verify_markers);
  assert.match(requests.at(-1).body.results[2].result.error, /No more audio/);
  assert.match(stepIssue(new Error("Incomplete step")), /incomplete reply/);
  assert.match(stepIssue(new Error("HTTP 429")), /usage limit/);
  assert.ok(!stepIssue(new Error("secret name")).includes("secret name"));
  const next = session([
    { tool: "control", args: { deck: 1, action: "pause" } },
  ]).host;
  const row = exchange("Pause deck 1");
  next.perform = async () => {
    next.step = async () => {
      throw Error("timeout");
    };
    return { result: { ok: true }, receipt: "Paused deck 1" };
  };
  await assert.rejects(runTurn(next, row, [], []), /timed out/);
  assert.deepEqual(row.actions, ["Paused deck 1"]);
});

test("Off limits advertised tools and stops model-supplied writes before dispatch", async () => {
  for (const [tool, action, permitted] of [
    ["drops", "cue", "compare"],
    ["friend_access", "set", "list"],
    ["transfer", "upload", "status"],
    ["share_track", "share", "list"],
    ["cloud_playlists", "sync", "contents"],
    ["transition", "start", "plan"],
  ]) {
    assert.equal(readable(tool, { action: permitted }), true);
    assert.equal(readable(tool, { action }), false);
    assert.equal(readable(tool, { action: [permitted] }), false);
  }
  const attempts = [
    { tool: "load", args: { tracks: ["t1"] } },
    { tool: "setting", args: { key: "assistant", value: "auto" } },
    { tool: "control", args: { action: "play", deck: 1, approved: true } },
    { tool: "transfer", args: { action: "upload" } },
    { tool: "listen", args: { track: "t1", starts: [0] } },
    { tool: "share_track", args: { action: "revoke" } },
    { tool: "cloud_playlists", args: { action: "share" } },
    { tool: "transition", args: { action: "start" } },
  ];
  const { host, requests } = session([
    ...attempts,
    { reply: "Read only.", tracks: [] },
  ]);
  host.permission = "off";
  await runTurn(host, exchange("Look around"), [], []);
  const { tools, results } = requests.at(-1).body;
  assert.deepEqual(Object.keys(tools).sort(), [
    "batch",
    "build_set",
    "cloud_playlists",
    "contents",
    "desk",
    "drops",
    "friend_access",
    "inspect",
    "live",
    "mixes",
    "people",
    "playlists",
    "recommend",
    "schedule",
    "search",
    "settings",
    "share_track",
    "show_tracks",
    "transfer",
    "transition",
    "vault",
  ]);
  assert.equal(results.length, attempts.length);
  for (const { result } of results)
    assert.match(result.error, /control is off/i);
  // Neither does a batch get a change past Off.
  const grouped = session([
    { tool: "batch", args: { calls: [attempts[0], attempts[2]] } },
    { reply: "Read only.", tracks: [] },
  ]);
  grouped.host.permission = "off";
  await runTurn(grouped.host, exchange("Look around"), [], []);
  const [first, second] =
    grouped.requests.at(-1).body.results[0].result.results;
  assert.match(first.result.error, /control is off/i);
  assert.match(second.result.skipped, /Not attempted/);
});

test("automatic permission still uses the signed-in authorization path", async () => {
  const { host } = session([
    { tool: "control", args: { deck: 1, action: "pause" } },
    { tool: "share_track", args: { action: "share" } },
    { reply: "Done", tracks: [] },
  ]);
  host.permission = "auto";
  const checks = [];
  host.perform = async (tool, _args, approve) => {
    await approve({
      kind: tool === "control" ? "live" : "share",
      title: "Control",
      lines: [],
    });
    return { result: { ok: true } };
  };
  host.propose = async (choice, automatic) => {
    checks.push([choice.kind, automatic]);
  };
  await runTurn(host, exchange("Pause and share"), [], []);
  assert.deepEqual(checks, [
    ["live", true],
    ["share", false],
  ]);
});

test("a bounded model turn shows real cards, respects a long gap and exports a graded interaction", async () => {
  const { host, requests } = session([
    { tool: "search", args: { query: "exercise" } },
    { reply: "Two tracks", tracks: ["t1", "t2", "t999"] },
  ]);
  const row = exchange("Find tracks", 1000 * 60 * 65);
  await runTurn(host, row, [exchange("Previous", 1)], ["Room joined"]);
  assert.equal(requests[0].body.gapMinutes, 64);
  assert.equal(requests[1].body.gapMinutes, undefined);
  assert.deepEqual(requests[1].body.changes, []);
  assert.equal(row.cards.length, 2);
  row.feedback = { helpful: true, note: "Keep both versions" };
  const sample = evaluation(row);
  assert.ok(!JSON.stringify(sample).includes("Previous"));
  assert.deepEqual(grade(row, sample.expected), []);
  assert.equal(
    grade(row, { minimumCards: 3, tools: ["recommend"], forbidden: ["search"] })
      .length,
    3,
  );
});
test("only set building reads load history and returns aggregate evidence to the model", async () => {
  const { host, requests } = session([
    { tool: "search", args: { query: "Exercise" } },
    { tool: "build_set", args: { theme: "Exercise", count: 2 } },
    { reply: "Draft", tracks: ["t1", "t2"] },
  ]);
  let reads = 0;
  host.setTaste = async () => {
    reads++;
    return {
      groups: [],
      sessions: [
        { started: 1734567800000, ids: ["000000", "000001", "private-gap"] },
      ],
    };
  };
  const row = exchange("Suggest two tracks");
  await runTurn(host, row, [], []);
  assert.equal(reads, 1);
  assert.equal(requests.at(-1).body.results.at(-1).result.rows[0].loadDays, 1);
  assert.doesNotMatch(
    JSON.stringify(requests),
    /1734567800000|private-gap|hidden-location/,
  );
  assert.equal(row.cards.length, 2);
});

test("one step can carry several calls, reads share the wait and changes stop at a failure", async () => {
  const calls = (...list) => ({
    tool: "batch",
    args: { calls: list.map(([tool, args]) => ({ tool, args })) },
  });
  const control = (deck) => ["control", { deck, action: "pause" }];
  const run = session([
    calls(
      ["search", { query: "Exercise 0" }],
      ["inspect", { track: "t1" }],
      ["inspect", { track: "t2" }],
      control(1),
      control(2),
      control(3),
      ["inspect", { track: "t1", limit: 1 }],
    ),
    calls(["batch", { calls: [] }], control(1)),
    { reply: "Done.", tracks: [] },
  ]);
  const log = [];
  let open = 0,
    most = 0;
  run.host.perform = async (tool, a) => {
    most = Math.max(most, ++open);
    log.push(tool + (a.deck ?? ""));
    await new Promise((resolve) => setTimeout(resolve, 5));
    open--;
    if (a.deck === 2) throw new Guidance("Deck 2 is held.");
    return a.deck
      ? { result: "paused", receipt: "Deck " + a.deck }
      : { result: "read" };
  };
  const row = exchange("Do several things");
  await runTurn(run.host, row, [], []);
  assert.equal(most, 2);
  assert.deepEqual(log, ["inspect", "inspect", "control1", "control2"]);
  assert.deepEqual(row.actions, ["Deck 1"]);
  const { results } = run.requests[1].body.results[0].result;
  assert.deepEqual(
    results.map((r) => r.tool),
    [
      "search",
      "inspect",
      "inspect",
      "control",
      "control",
      "control",
      "inspect",
    ],
  );
  assert.equal(results[0].result.rows[0].title, "Exercise 0");
  assert.match(results[4].result.error, /held/);
  assert.match(results[5].result.skipped, /earlier change failed/);
  assert.match(
    run.requests[2].body.results[1].result.error,
    /ordinary tools only/,
  );
  // One round trip for seven calls.
  assert.equal(run.requests.length, 3);
});

test("a request without an answer is handed to the next one, however often it failed", async () => {
  const run = session([{ reply: "On it.", tracks: [] }]);
  const row = (question, extra) => ({ ...exchange(question), ...extra });
  const prior = [
    row("Find one", { answer: "Here." }),
    row("Quad drop these", { failed: true, actions: ["Loaded deck 1"] }),
    row("what just try", { failed: true, answer: "No reply" }),
  ];
  await runTurn(run.host, exchange("again"), prior, []);
  assert.deepEqual(run.requests[0].body.unfinished, {
    requests: ["Quad drop these", "what just try"],
    done: ["Loaded deck 1"],
  });
  const later = session([{ reply: "Hi.", tracks: [] }]);
  await runTurn(
    later.host,
    exchange("hello"),
    [...prior, row("thanks", { answer: "Sure." })],
    [],
  );
  assert.equal(later.requests[0].body.unfinished, undefined);
});

test("approval refusal stops the turn, and stopping during a model request cannot run a late action", async () => {
  const { host, requests } = session([
    { tool: "playlist", args: { action: "delete" } },
  ]);
  host.perform = async (_, args, approve) => {
    await approve(args);
    throw Error("continued");
  };
  await assert.rejects(runTurn(host, exchange("Test"), [], []), Declined);
  assert.equal(requests.length, 1);
  const { host: late, controller } = session([]);
  late.step = async () => {
    controller.abort();
    return { tool: "control", args: { action: "play" } };
  };
  await assert.rejects(runTurn(late, exchange("Play"), [], []), {
    name: "AbortError",
  });
});
test("repeated unknown tools, oversized histories and many observations stay bounded", async () => {
  const { host, requests } = session(
    Array.from({ length: 20 }, () => ({ tool: "unknown", args: {} })),
  );
  const history = Array.from({ length: 80 }, () => ({
    ...exchange("a".repeat(3000)),
    answer: "b".repeat(7000),
  }));
  await assert.rejects(
    runTurn(host, exchange("Continue"), history, []),
    /step limit/,
  );
  assert.equal(requests.length, 12);
  assert.ok(requests.every((r) => r.length <= 48000));
});
