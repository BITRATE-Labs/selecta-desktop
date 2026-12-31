import { test } from "node:test";
import assert from "node:assert/strict";
import {
  followOffer,
  isFavorite,
  markPoints,
  mixId,
  offerStands,
  withFavorite,
} from "../src/favorite-mix.ts";
import { activeTags, capture, markKey, recommend } from "../src/mix-marks.ts";
import { mixRows } from "../src/mix-rows.ts";
import { mixHint } from "../src/wave-markers.ts";
import { recommendPlaylist } from "../src/playlist-recommendations.ts";

const deck = (id, pos, playing = true) => ({
  id,
  pos,
  length: 1000,
  playing,
  marks: { cue: 0, drop: 0 },
});
const songs = ["a", "b", "c"].map((id) => ({
  id,
  title: id.toUpperCase(),
  artist: "",
  marks: { bpm: 0 },
  phrases: [100, 200].map((at) => ({ at, origin: "manual", kind: "phrase" })),
}));
const pair = (a, b, when) => [
  { id: a, at: 100, when },
  { id: b, at: 200, when },
];
const saved = (groups) => JSON.parse(JSON.stringify(groups));

test("Favorite mix is offered for as long as another press would mark the same points", () => {
  const decks = [deck("a", 110), deck("b", 210)];
  const now = () => markPoints(decks, songs);
  const offer = { mix: capture(decks, songs), points: now(), held: false };
  decks[0].pos = 199;
  decks[1].pos = 900;
  assert.equal(offerStands(offer, now()), true);
  // One of the two reaches its next cue.
  decks[0].pos = 200;
  assert.equal(offerStands(offer, now()), false);
  decks[0].pos = 110;
  for (const other of [
    [decks[1], decks[0]],
    [decks[0], deck("c", 210)],
    [...decks, deck("c", 110)],
    [decks[0], { ...decks[1], playing: false }],
  ])
    assert.equal(
      offerStands(offer, markPoints(other, [...songs])),
      false,
      JSON.stringify(other.map((d) => d.id)),
    );
});

test("The first seconds keep the offer in the next phrase, and the star stays a moment", () => {
  const mix = pair("a", "b", 1);
  const offer = { mix, points: "then", held: true };
  assert.equal(offerStands(offer, "now"), true);
  assert.equal(offerStands({ ...offer, held: false }, "now"), false);
  const [starred] = withFavorite([mix], mix, true);
  const chosen = { ...offer, mix: starred };
  assert.equal(offerStands(chosen, "then"), true);
  assert.equal(offerStands({ ...chosen, held: false }, "then"), false);
});

test("The star goes to the mix that was marked and can be taken back", () => {
  const first = pair("a", "b", 1),
    second = pair("a", "b", 2),
    old = [
      { id: "a", at: 100 },
      { id: "b", at: 200, offMaster: true },
    ];
  const groups = [second, first, old];
  const next = saved(withFavorite(groups, first, true));
  assert.deepEqual(next.map(isFavorite), [false, true, false]);
  assert.ok(next[1].every((p) => p.favorite === true));
  // A mark from before the field reads, takes the star and loses it unchanged.
  const older = saved(withFavorite(next, old, true));
  assert.deepEqual(older.map(isFavorite), [false, true, true]);
  assert.equal(mixId(older[2]), mixId(old));
  assert.deepEqual(saved(withFavorite(older, older[2], false))[2], old);
  assert.equal(withFavorite([second], first, true), undefined);
  // The time and the star do not make the same mix a new one.
  assert.equal(markKey(next[1]), markKey(second));
});

test("A change anywhere else reaches the button", () => {
  const mix = pair("a", "b", 1);
  const offer = { mix, points: "", held: true };
  const starred = saved(withFavorite([mix], mix, true));
  assert.equal(isFavorite(followOffer(offer, starred).mix), true);
  assert.equal(followOffer(offer, []), undefined);
  assert.equal(followOffer(undefined, starred), undefined);
});

test("The waveform keeps the place and color of a mark and says it is a favorite", () => {
  const groups = [pair("a", "c", 2), pair("a", "b", 1)];
  const before = activeTags(groups, ["a", "b", "c"]);
  const starred = saved(withFavorite(groups, groups[1], true));
  const after = activeTags(starred, ["a", "b", "c"], before);
  assert.deepEqual(
    after.get("a").map((t) => [t.color, t.favorite]),
    before.get("a").map((t, i) => [t.color, i ? true : undefined]),
  );
  const hint = (tags) =>
    mixHint(tags.get("b"), (at) => at / 10, [100, 26], false, 20, 13).hint;
  assert.equal(hint(before), "Mix mark · On master");
  assert.equal(hint(after), "Favorite mix · On master");
});

test("A favorite pair ranks above a plain mark that fits better", () => {
  const rows = [
    { ...songs[0], key: "4A", marks: { bpm: 174 }, artist: "Artist" },
    { ...songs[1], key: "4A", marks: { bpm: 174 }, artist: "Artist" },
    { ...songs[2], key: "9B", marks: { bpm: 100 } },
  ];
  const plain = [pair("a", "b", 1), pair("a", "c", 1)];
  const starred = withFavorite(plain, plain[1], true);
  const rank = (groups) =>
    recommend(rows, ["a"], "4A", 174, "Artist", groups, (s) => s.key);
  assert.deepEqual(
    rank(plain).rows.map((s) => s.id),
    ["b", "c"],
  );
  const result = rank(starred);
  assert.deepEqual(
    result.rows.map((s) => s.id),
    ["c", "b"],
  );
  assert.match(result.reasons.get("c"), /^Favorite mix/);
  assert.match(result.reasons.get("b"), /^Marked mix/);
  assert.equal(result.badges.get("c"), "favorite");

  const list = (groups) => recommendPlaylist(rows, [rows[0]], { groups });
  assert.equal(list(plain).rows[0].id, "b");
  assert.equal(list(starred).rows[0].id, "c");
  assert.equal(list(starred).reasons.get("c"), "Favorite mix with A");
});

test("The list has both tracks, both positions and the day", () => {
  const when = Date.UTC(2026, 11, 30, 12);
  const mix = [
    { id: "a", at: 66 * 48000, when, favorite: true },
    { id: "b", at: 132 * 48000, when, favorite: true },
  ];
  const old = [{ id: "c", at: 0, favorite: true }];
  const { tracks } = mixRows(
    [mix, old],
    new Map(songs.map((song) => [song.id, song])),
  );
  assert.deepEqual(
    tracks.map((t) => t.id),
    ["a", "b", "c"],
  );
  assert.match(tracks[0].mixRow.note, /^01:06 \+ B 02:12 · .*30/);
  assert.match(tracks[1].mixRow.note, /^02:12 \+ A 01:06 · /);
  assert.equal(tracks[2].mixRow.note, "00:00");
  assert.equal(tracks[1].mixRow.mix, mix);
});
