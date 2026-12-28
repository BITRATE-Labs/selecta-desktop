import test from "node:test";
import assert from "node:assert/strict";
import {
  rankPackets,
  rankReceiver,
  restoreRanking,
} from "../src/playlist-rank-job.ts";
import { recommendPlaylist } from "../src/playlist-recommendations.ts";
import { learnedPairs, listeningHistory } from "../src/set-history.ts";

const song = (id, bpm = 0, key = "", genre = "", artist = "") => ({
  id,
  title: "Track " + id,
  path: id + ".wav",
  artist,
  key,
  tagged: bpm > 0,
  marks: { bpm: bpm || 120 },
  meta: { Genre: genre },
});
const ids = (result) => result.rows.map((row) => row.id);
const mark = (...tracks) => tracks.map((id) => ({ id, at: 0 }));
const hidden = { has: (row) => row.id.startsWith("hidden") };

test("every distinct audible playlist partner earns a vote even without tags", () => {
  const seeds = ["a", "b", "c", "c"].map((id) => song(id));
  const library = ["single", "two", "three", "muted", "cue", "other"].map(
    (id) => song(id),
  );
  const groups = [
    ...Array.from({ length: 30 }, () => mark("single", "a")),
    mark("two", "b", "a", "two"),
    mark("a", "two"),
    mark("three", "a"),
    mark("c", "three"),
    mark("b", "three"),
    [{ id: "muted", offMaster: true }, ...mark("c")],
    [{ id: "b", offMaster: true }, ...mark("cue")],
    mark("other", "muted"),
  ];
  const result = recommendPlaylist([...seeds, ...library], seeds, { groups });
  assert.deepEqual(ids(result), ["three", "two", "single"]);
  assert.equal(result.seedCount, 3);
  assert.match(
    result.reasons.get("three"),
    /Marked mix with Track a.*3 playlist tracks/,
  );
  assert.match(result.reasons.get("two"), /2 playlist tracks/);
  assert.equal(result.reasons.get("single"), "Marked mix with Track a");
  assert.equal(result.badges.get("three"), "marked");
  assert.deepEqual(
    recommendPlaylist(library, seeds, { groups: groups.reverse() }),
    result,
  );
});

test("hidden seeds and missing or hidden candidates cannot leak through marks", () => {
  const seeds = [song("visible"), song("hidden-seed")];
  const rows = [
    song("hidden-item"),
    { ...song("missing"), unavailable: "Offline" },
    song("other"),
    song("good"),
  ];
  const groups = [
    mark("visible", "hidden-item", "missing", "good"),
    mark("hidden-seed", "other"),
  ];
  const result = recommendPlaylist(rows, seeds, { hidden, groups });
  assert.equal(result.seedCount, 1);
  assert.deepEqual(ids(result), ["good"]);
  assert.deepEqual([...result.reasons.keys()], ["good"]);
  assert.deepEqual([...result.badges.keys()], ["good"]);
  assert.deepEqual(
    ids(recommendPlaylist(rows, [seeds[1]], { hidden, groups })),
    [],
  );
});

test("each part of a mixed playlist supplies its own tempos, styles and keys", () => {
  const slow = song("slow", 124, "Am", "House");
  const fast = song("fast", 174, "2A", "Breaks; Bass");
  const playlist = [slow, fast];
  const rows = [
    song("middle", 149, "8A", "House"),
    song("crossed", 174, "8A", "House"),
    song("first", 124, "8A", "HOUSE"),
    song("last", 174, "2A", "BASS"),
    song("half", 87, "2A", "Breaks"),
    song("double", 248, "8A", "House"),
  ];
  const result = recommendPlaylist([...playlist, ...rows], playlist);
  assert.deepEqual(ids(result), ["first", "last", "double", "half", "crossed"]);
  assert.match(result.reasons.get("last"), /With Track fast.*BASS.*Same key/);
  assert.match(result.reasons.get("first"), /With Track slow.*Same key/);
  assert.match(result.reasons.get("half"), /87 BPM half-time/);
  assert.match(result.reasons.get("double"), /248 BPM double-time/);
  assert.equal(result.reasons.get("crossed"), "With Track fast · 174 BPM");
  assert.deepEqual(
    recommendPlaylist(rows.reverse(), playlist.reverse()),
    result,
  );
});

test("distinct support breaks a tie without burying a smaller style or counting repeated rows", () => {
  const rare = song("rare", 174, "1A", "Bass");
  const common = Array.from({ length: 200 }, (_, i) =>
    song("seed" + i, 126, "7B", "House"),
  );
  const rows = [
    { ...song("popular", 126), localPlays: 9999, sourcePlays: 9999 },
    song("minority", 174, "1A", "Bass"),
    song("majority", 126, "7B", "House"),
  ];
  const seeds = [rare, ...common];
  const result = recommendPlaylist(rows, seeds);
  assert.deepEqual(ids(result), ["majority", "minority", "popular"]);
  assert.match(result.reasons.get("majority"), /Track seed0 \+199/);
  const repeated = Array(500).fill(rare);
  assert.deepEqual(recommendPlaylist(rows, [...repeated, ...common]), result);
});

test("metadata gaps never turn placeholder tempos, unknown keys or empty credits into evidence", () => {
  const unknown = { ...song("blank"), key: "?", artist: "Unknown Artist" };
  const rows = [
    song("fallback", 120),
    song("also-blank", 0, "?", "", "Unknown Artist"),
  ];
  for (const seeds of [
    [],
    [unknown],
    [song("too-fast", 999)],
    [song("nan", Infinity)],
  ])
    assert.deepEqual(ids(recommendPlaylist(rows, seeds)), []);
  const reference = {
    ...song("reference", 130, "", "Deep House", "One & Two"),
    unavailable: "No local audio",
  };
  const result = recommendPlaylist(
    [
      song("genre", 0, "", "Deep House"),
      song("partial", 0, "", "House"),
      song("credit", 0, "", "", "TWO"),
      reference,
    ],
    [reference],
  );
  assert.deepEqual(ids(result), ["genre", "credit"]);
  assert.match(result.reasons.get("genre"), /Deep House/);
  assert.match(result.reasons.get("credit"), /Same artist/);
});

test("collection aliases collapse seeds and candidates while alternate edits remain eligible", () => {
  const seed = { ...song("seed", 132), path: "X:/Test/seed.wav" };
  const encoded = {
    ...song("copy", 132, "", "", "Solo"),
    meta: { ISRC: "ZZ-AAA-00-00001", TotalTime: "120" },
  };
  const alternate = { ...encoded, id: "edit", title: "Alternate" };
  const linked = song("linked", 132);
  const rows = [
    seed,
    { ...song("same-path", 132), path: "x:\\Test\\seed.wav" },
    { ...encoded, id: "better-format" },
    alternate,
    linked,
    song("native", 132),
    song("file", 132),
    song("file", 132),
    { ...song("remote", 132), fileId: "file" },
    song("hidden-copy", 132),
    song("hidden-alias-file", 132),
  ];
  const result = recommendPlaylist(
    rows,
    [
      seed,
      encoded,
      song("seed-row"),
      { ...song("ref:beatport:9"), unavailable: "Link" },
    ],
    {
      bindings: {
        "seed-row": { id: "seed" },
        native: { id: "file" },
        "hidden-copy": { id: "hidden-alias-file" },
      },
      hidden: { has: (s) => s.id === "hidden-copy" },
      beatport: new Map([["9", linked]]),
      groups: [
        mark("seed-row", "native"),
        mark("seed", "file"),
        mark("bp:9", "file"),
      ],
    },
  );
  assert.equal(result.seedCount, 3);
  assert.deepEqual(ids(result), ["file", "edit"]);
  assert.equal(result.rows[0], rows[6]);
  assert.match(result.reasons.get("file"), /2 playlist tracks/);
});

test("reviewed, practiced and performed pairings apply across all seed aliases", () => {
  const sets = [
    { mode: "Review", pairs: [["recorded", "b"]] },
    {
      mode: "Practice",
      pairs: [
        ["a", "practice"],
        ["a", "live"],
      ],
    },
    { mode: "Performance", pairs: [["native", "live-row"]] },
  ];
  const history = { ...listeningHistory(sets), pairs: learnedPairs(sets) };
  const options = {
    bindings: { native: { id: "b" }, "live-row": { id: "live" } },
    history,
  };
  const query = (filter) =>
    recommendPlaylist(
      ["practice", "live", "recorded"].map((id) => song(id)),
      [song("a"), song("b")],
      { ...options, filter },
    );
  const result = query("all");
  assert.deepEqual(ids(result), ["live", "recorded", "practice"]);
  assert.equal(result.badges.get("live"), "livePair");
  assert.equal(result.badges.get("practice"), "practicedPair");
  assert.match(result.reasons.get("recorded"), /Recorded double with Track b/);
  assert.deepEqual(ids(query("livePair")), ["live"]);
  assert.deepEqual(ids(query("practicedPair")), ["practice"]);
  assert.deepEqual(ids(query("newPair")), ["recorded", "practice"]);
  assert.deepEqual(ids(query("unplayed")), ["recorded", "practice"]);
});

test("harmonic relationships follow the deck wheel and key preference", () => {
  const rows = ["4A", "7B", "4B", "3A"].map((key) => song(key, 128, key));
  const run = (keyMode) =>
    recommendPlaylist(rows, [song("seed", 128, "4A")], { keyMode });
  const normal = run("normal");
  assert.deepEqual(ids(normal), ["4A", "7B", "4B", "3A"]);
  assert.match(normal.reasons.get("7B"), /Parallel key/);
  assert.match(normal.reasons.get("4B"), /Relative key/);
  assert.match(normal.reasons.get("3A"), /Adjacent key/);
  assert.equal(ids(run("B"))[0], "7B");
});

test("compatible key groups contribute beyond the closest exact match", () => {
  const seeds = ["1A", "2A", "3A", "7A"].map((key) =>
    song("seed-" + key, 128, key),
  );
  const exact = song("one", 128, "7A");
  const adjacent = song("several", 128, "2A");
  const result = recommendPlaylist([exact, adjacent], seeds);
  assert.deepEqual(ids(result), ["several", "one"]);
  assert.match(result.reasons.get("several"), /Track seed-2A.*Same key/);
});

test("a large uniform playlist is indexed once, including its final marked track", (t) => {
  const rows = Array.from({ length: 16000 }, (_, i) =>
    song(String(i), 128, "8A", "House"),
  );
  const seeds = rows.slice(0, 4000);
  const start = performance.now();
  const result = recommendPlaylist(rows, seeds, {
    groups: [mark("3999", "15999")],
  });
  t.diagnostic(
    "4000 seeds and 12000 candidates in " +
      Math.round(performance.now() - start) +
      " ms",
  );
  assert.equal(result.rows.length, 12000);
  assert.equal(result.rows[0], rows.at(-1));
  assert.match(result.reasons.get("5000"), /\+3999/);
});

test("worker batches keep original library rows and never send unused metadata or cue snapshots", () => {
  const original = {
    ...song("last", 128, "8A", "House"),
    notes: { text: "unused" },
    analysis: { phrases: [{ at: 1 }] },
    meta: { Genre: "House", Comment: "unused" },
  };
  const rows = [
    ...Array.from({ length: 1100 }, (_, i) => song("row" + i, 128, "8A")),
    song("hidden-song"),
    original,
  ];
  const playlist = [song("seed", 128, "8A", "House")];
  const group = mark("provider", "native");
  group[0].mix = { position: 1 };
  const input = {
    rows,
    playlist,
    options: {
      groups: [group, mark("seed", "hidden-song")],
      bindings: { provider: { id: "seed" }, native: { id: "last" } },
      beatport: new Map([["4", original]]),
      hidden,
    },
  };
  const receive = rankReceiver();
  let reply;
  let count = 0;
  for (const packet of rankPackets(input)) {
    assert.doesNotMatch(JSON.stringify(packet), /unused|phrases|position/);
    if (packet.songs) assert.ok(packet.songs.length <= 512);
    reply = receive(structuredClone(packet));
    count++;
  }
  assert.ok(count >= 6);
  const result = restoreRanking(rows, structuredClone(reply));
  assert.deepEqual(result, recommendPlaylist(rows, playlist, input.options));
  assert.equal(result.rows[0], original);
  assert.equal(result.badges.has("hidden-song"), false);
});
