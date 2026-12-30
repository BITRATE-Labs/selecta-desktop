import { test } from "node:test";
import assert from "node:assert/strict";
import { artistNetwork } from "../src/artist-network.ts";
import { recommend } from "../src/mix-marks.ts";
import { contributorLinks, contributorPaths } from "../src/pair-network.ts";
import { recommendPlaylist } from "../src/playlist-recommendations.ts";
import {
  rankPackets,
  rankReceiver,
  restoreRanking,
} from "../src/playlist-rank-job.ts";

const song = (id, artist, title = "Signal " + id) => ({
  id,
  artist,
  title,
  path: "",
  marks: { bpm: 0 },
  key: "",
});
const ids = (result) => result.rows.map((s) => s.id);
const emptyHistory = { performed: new Set(), practiced: new Set() };

function rankings(rows, referenceSong, groups = [], hidden = () => false) {
  const deck = recommend(
    rows,
    [referenceSong.id],
    "",
    referenceSong.marks?.bpm ?? 0,
    referenceSong.artist,
    groups,
    (s) => s.key,
    [],
    new Map(),
    undefined,
    referenceSong.meta?.Genre,
    [],
    { referenceSong, history: emptyHistory, discover: false, hidden },
  );
  const playlist = recommendPlaylist(rows, [referenceSong], {
    groups,
    hidden: { has: (s) => hidden(s.id) },
  });
  return [deck, playlist];
}

test("saved mixes lead original artists, shared remixers and credits across different roles", () => {
  const seed = song("start", "Source Unit", "Pulse (Tone Unit Remix)");
  const rows = [
    song("cross", "Tone Unit"),
    song("remix", "Other Unit", "Bells (Tone Unit Remix)"),
    song("original", "SOURCE UNIT"),
    song("marked", "No relation"),
  ];
  const groups = [[{ id: seed.id }, { id: "marked" }]];
  for (const result of rankings(rows, seed, groups)) {
    assert.deepEqual(ids(result), ["marked", "original", "remix", "cross"]);
    assert.match(result.reasons.get("marked"), /Marked mix/);
    assert.match(result.reasons.get("original"), /Same artist/);
    assert.match(result.reasons.get("remix"), /Same remixer/);
    assert.match(result.reasons.get("cross"), /Shared contributor/);
    assert.equal(result.badges.has("remix"), false);
  }
});

test("every original artist in a five-way credit matches, including incomplete title rows", () => {
  const names = [
    "Unit Red",
    "Unit Blue",
    "Unit Gold",
    "Unit Green",
    "Unit Violet",
  ];
  const seed = { id: "start", artist: names.join(", ") };
  const rows = names.map((artist, i) => ({ id: String(i), artist }));
  rows.push({ id: "uncredited" }, { id: "partial", artist: "Unit" });
  for (const result of rankings(rows, seed)) {
    assert.deepEqual(ids(result), ["0", "1", "2", "3", "4"]);
    assert.match(result.reasons.get("4"), /Same artist/);
  }
});

test("an edit, bootleg and remix connect solo tracks up to three steps from a performer", () => {
  const bridges = [
    song("mix", "Unit One", "Pulse (Unit Two Remix)"),
    song("edit", "Unit Two", "Tone (Unit Three Edit)"),
    song("bootleg", "Unit Three", "Echo (Unit Four Bootleg)"),
    song("further", "Unit Four, Unit Five"),
  ];
  const solos = ["Five", "Four", "Three", "Two"].map((name) =>
    song(name, "Unit " + name),
  );
  for (const result of rankings(
    [...bridges, ...solos],
    song("start", "Unit One"),
  )) {
    assert.deepEqual(
      ids(result).filter((id) => /^[A-Z]/.test(id)),
      ["Two", "Three", "Four"],
    );
    assert.match(result.reasons.get("Two"), /share a credit/);
    assert.match(result.reasons.get("Three"), /through one artist/);
    assert.match(result.reasons.get("Four"), /through two artists/);
    assert.equal(result.reasons.has("Five"), false);
  }
});

test("repeated credits cannot multiply a path and a compilation cannot link every artist", () => {
  const paths = (rows) =>
    contributorPaths(new Set(["a"]), contributorLinks(rows));
  const shared = [
    ["a", "b"],
    ["b", "c"],
    ["c", "d"],
  ];
  const single = paths(shared);
  const repeated = paths([...shared, ...shared, ["c", "b"]]);
  assert.deepEqual(repeated, single);
  assert.ok(single.get("b").score > single.get("c").score);
  assert.ok(single.get("c").score > single.get("d").score);
  const broad = Array.from({ length: 5000 }, (_, n) => "unit-" + n);
  assert.equal(paths([["a", ...broad]]).size, 0);
  const hub = paths([...shared, ...broad.map((id) => ["b", id])]);
  assert.ok(hub.get("c").score < single.get("c").score);
});

test("hidden, private, remote and missing tracks cannot supply artist links or seed titles", () => {
  const seed = song("start", "North Unit");
  const other = song("other", "East Unit");
  const bridge = song("bridge", "North Unit, East Unit");
  for (const flags of [
    { privateTrack: true },
    { privateList: true },
    { remote: true },
    { inheritedLock: true },
    { friendPlay: {} },
    { away: "away" },
    { unavailable: "Missing" },
  ]) {
    for (const result of rankings([other, { ...bridge, ...flags }], seed)) {
      assert.equal(result.reasons.has("other"), false);
    }
  }
  for (const result of rankings(
    [bridge, other],
    seed,
    [],
    (id) => id === bridge.id,
  ))
    assert.deepEqual(ids(result), []);
  const privateSeed = { ...seed, privateList: true };
  const result = recommendPlaylist([other], [privateSeed], {
    groups: [[{ id: seed.id }, { id: other.id }]],
  });
  assert.equal(result.reasons.get("other"), "Marked mix with a playlist track");
});

test("genre ties retain credit evidence, and an incompatible tempo still blocks a playlist suggestion", () => {
  const style = { marks: { bpm: 174 }, meta: { Genre: "Bass" } };
  const seed = { ...song("seed", "Source Unit"), ...style };
  const rows = [song("a", "Other Unit"), song("b", "Source Unit")].map((s) => ({
    ...s,
    ...style,
  }));
  for (const result of rankings(rows, seed)) {
    assert.deepEqual(ids(result), ["b", "a"]);
    assert.match(result.reasons.get("b"), /Same artist/);
    assert.match(result.reasons.get("b"), /Bass/);
  }
  assert.deepEqual(
    ids(recommendPlaylist([{ ...rows[1], marks: { bpm: 126 } }], [seed])),
    [],
  );
});

test("playlist worker receives mix credits and preserves privacy exclusions", () => {
  const rows = [
    { ...song("piece", "Other Unit"), meta: { Mix: "Tone Unit Remix" } },
    { ...song("borrowed", "Source Unit, Side Unit"), friendPlay: {} },
    song("solo", "Side Unit"),
  ];
  const playlist = [song("start", "Source Unit", "Pulse (Tone Unit Remix)")];
  const receive = rankReceiver();
  let reply;
  for (const packet of rankPackets({ rows, playlist, options: {} }))
    reply = receive(structuredClone(packet));
  const result = restoreRanking(rows, reply);
  assert.deepEqual(result, recommendPlaylist(rows, playlist));
  assert.deepEqual(ids(result), ["piece"]);
  assert.match(result.reasons.get("piece"), /Same remixer/);
});

test("edited credit fields invalidate earlier results on the same objects", () => {
  const reference = song("start", "Source Unit", "Pulse (Tone Unit Edit)");
  const candidate = song("edit", "Other Unit", "Signal (Tone Unit Edit)");
  const evidence = () => artistNetwork([candidate], [reference])(candidate);
  assert.equal(evidence().reason, "Same editor");
  candidate.title = "Signal";
  assert.equal(evidence(), undefined);
  candidate.artist = "Source Unit";
  assert.equal(evidence().reason, "Same artist");
  reference.privateTrack = true;
  assert.equal(evidence(), undefined);
});

test("a guest, remixer, editor and bootleg artist each match independently on a nested version", () => {
  const seed = song(
    "seed",
    "Initial Unit feat. Guest Unit",
    "Signal (Tone Unit Remix) (Clip Unit Edit) (Loop Unit Bootleg)",
  );
  const rows = [
    song("guest", "Guest Unit"),
    song("edit", "Other Edit", "Test (Clip Unit Edit)"),
    song("remix", "Other Mix", "Test (Tone Unit Remix)"),
    song("bootleg", "Other Bootleg", "Test (Loop Unit Bootleg)"),
  ];
  for (const result of rankings(rows, seed)) {
    assert.equal(result.reasons.get("guest"), "Shared contributor");
    assert.equal(result.reasons.get("remix"), "Same remixer");
    assert.equal(result.reasons.get("edit"), "Same editor");
    assert.equal(result.reasons.get("bootleg"), "Same bootleg artist");
  }
});

test("a reused collection forgets old paths, remixer tags and hidden connectors", () => {
  const seed = song("seed", "Source Unit");
  const solo = song("solo", "Other Unit");
  const connector = {
    ...song("copy", "Other Unit", "Signal"),
    recordingId: "recording",
    meta: {},
  };
  const rows = [solo, connector];
  const hasPath = (hidden) => !!artistNetwork(rows, [seed], hidden)(solo);
  assert.equal(hasPath(), false);
  connector.path = "Other Unit - Signal (Source Unit Edit).wav";
  assert.equal(hasPath(), true);
  connector.path = "Other Unit - Signal.wav";
  assert.equal(hasPath(), false);
  connector.meta.Remixer = "Source Unit";
  assert.equal(hasPath(), true);
  connector.meta.Remixer = "";
  assert.equal(hasPath(), false);
  connector.meta.Mix = "Source Unit Bootleg";
  assert.equal(hasPath(), true);
  assert.equal(
    hasPath((id) => id === connector.recordingId),
    false,
  );
  assert.equal(hasPath(), true);
  connector.privateList = true;
  assert.equal(hasPath(), false);
});

test("an indirect mix connection reinforces a shared artist even when tempo and key are absent", () => {
  const seed = song("seed", "Source Unit");
  const rows = ["artist", "both"].map((id) => song(id, seed.artist));
  const groups = [seed.id, "both"].map((id) => [{ id }, { id: "partner" }]);
  for (const result of rankings(rows, seed, groups)) {
    assert.deepEqual(ids(result), ["both", "artist"]);
    assert.match(result.reasons.get("both"), /partner in common/);
    assert.equal(result.badges.has("both"), false);
  }
});
