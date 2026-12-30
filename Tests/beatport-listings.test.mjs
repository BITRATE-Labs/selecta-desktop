import test from "node:test";
import assert from "node:assert/strict";
import {
  listingIndex,
  parseListing,
  savedListings,
  storePage,
} from "../src/beatport-listings.ts";
import {
  chooseListing,
  savedChoice,
  suggestedId,
} from "../src/beatport-choice.ts";
import { applyTags } from "../src/local-tags.ts";

const a = {
  id: "10001",
  title: "Silver Map (Original Mix)",
  artist: "Grove, Pocket",
  isrc: "GBABC2500042",
  seconds: 180,
  label: "Line",
  release_date: "2026-03-03T10:01:01Z",
};
const song = {
  id: "c".repeat(64),
  title: "Silver map",
  artist: "Pocket; Grove",
  path: "/music/from-another-store.wav",
  meta: { TotalTime: "179.99", ISRC: "GB-ABC-25-00042" },
  from: { name: "Folder" },
  marks: { grid: 123 },
  mine: { pinned: ["grid"] },
};
const index = (...items) => listingIndex(items);
const ids = (rows) => rows.map((t) => t.id);

test("a non-store file gets a store page without changing its source or playback copy", () => {
  const prior = globalThis.structuredClone(song);
  const matches = index(a, a)(song);
  assert.deepEqual(matches, [
    { id: a.id, via: "ISRC", label: "Line", date: "2026-03-03" },
  ]);
  const projected = { ...song, beatportListings: matches };
  assert.equal(suggestedId(projected, undefined), a.id);
  assert.equal(storePage(a.id), "https://www.beatport.com/track/-/10001");
  assert.equal(projected.beatport, undefined);
  assert.deepEqual(prior, song);
  assert.deepEqual(ids(index(a)({ ...song, meta: { TotalTime: "178" } })), [
    a.id,
  ]);
  assert.deepEqual(ids(index(a)({ ...song, meta: { ISRC: a.isrc } })), [a.id]);
  assert.equal(
    index(a)({ ...song, meta: { TotalTime: "180" } })[0].via,
    "Artist, title and length",
  );
});

test("a conflicting mix, artist, code, length or imported number blocks the suggestion", () => {
  for (const change of [
    { title: "Silver Map (VIP)" },
    { title: "Silver Map (Radio Edit)" },
    { artist: "Grove" },
    { meta: { ...song.meta, Mix: "Extended Mix" } },
    { meta: { ...song.meta, TotalTime: "177.99" } },
    { meta: { ...song.meta, ISRC: "GBABC2500043" } },
    { meta: {} },
    { path: "/somewhere/7654321_Silver Map.mp3" },
    { beatport: { id: "223", state: "separate" } },
    { privateTrack: true },
    { inheritedLock: true },
    { privateList: true },
    { unavailable: "Missing" },
    { remote: true },
    { friendPlay: {} },
    { roomContribution: true },
    { supplier: "other" },
  ])
    assert.deepEqual(
      index(a)({ ...song, ...change }),
      [],
      JSON.stringify(change),
    );
  assert.deepEqual(listingIndex([a], { pinned: { [a.id]: null } })(song), []);
  assert.deepEqual(listingIndex([a], { review: [a.id] })(song), []);
  for (const change of [
    { artist: "Another" },
    { title: "New title" },
    { seconds: 120 },
    { isrc: "GBABC2500043" },
  ]) {
    const b = { ...a, ...change };
    assert.deepEqual(index(a, b)(song), []);
    assert.deepEqual(index(b, a)(song), []);
  }
});

test("the same recording on several releases needs review and a user choice survives a reload", () => {
  const b = { ...a, id: "20003" };
  const matches = index(b, a)(song);
  assert.deepEqual(ids(matches), [a.id, b.id]);
  assert.deepEqual(ids(index({ ...b, isrc: "" }, a)(song)), [a.id]);
  const row = { ...song, beatportListings: matches };
  const entries = new Map();
  const storage = {
    getItem: (k) => entries.get(k),
    setItem: (k, v) => entries.set(k, v),
  };
  assert.equal(suggestedId(row, savedChoice(storage, row)), undefined);
  chooseListing(storage, row, b.id);
  assert.equal(suggestedId(row, savedChoice(storage, { ...row })), b.id);
  assert.equal(savedChoice(storage, { ...row, id: "other" }), undefined);
  const single = { ...row, beatportListings: [a] };
  chooseListing(storage, row, null);
  assert.equal(suggestedId(single, savedChoice(storage, row)), undefined);
  chooseListing(storage, row, undefined);
  assert.equal(suggestedId(single, savedChoice(storage, row)), a.id);
  assert.throws(() => chooseListing(storage, row, "invalid"));
  assert.throws(() =>
    chooseListing(storage, { ...row, privateList: true }, a.id),
  );
  assert.equal(
    suggestedId({ ...row, beatport: { id: "123", state: "linked" } }, b.id),
    "123",
  );
});

test("saved playlists and imported references agree on one listing, including corrected local credits", () => {
  const listed = listingIndex(
    savedListings(
      { sets: { list: { items: [a] } } },
      {
        "ref:beatport:10001": { ...a, seconds: "180" },
        "ref:spotify:10002": { ...a, seconds: "180" },
        "ref:beatport:10003": {
          ...a,
          seconds: "180",
          title: "Silver Map (Live)",
        },
      },
    ),
  );
  const before = { ...song, title: "Wrong name" };
  assert.deepEqual(listed(before), []);
  assert.deepEqual(
    ids(listed(applyTags(before, new Map([[song.id, { title: song.title }]])))),
    [a.id],
  );
  assert.deepEqual(
    ids(listed({ ...song, title: "Pocket; Grove - Silver map" })),
    [a.id],
  );
  const only = listingIndex(
    savedListings(undefined, { "ref:beatport:5566": { ...a, seconds: "180" } }),
  );
  assert.deepEqual(ids(only(song)), ["5566"]);
});

test("an existing tagged copy supplies a listing without a playlist, guesses never propagate", () => {
  const copy = {
    ...song,
    id: "file-b",
    meta: { ...song.meta, BeatportTag: a.id },
  };
  const match = (...sources) =>
    listingIndex(savedListings(undefined, undefined, [song, ...sources]));
  assert.deepEqual(ids(match(copy)(song)), [a.id]);
  assert.deepEqual(
    ids(
      match({
        ...copy,
        meta: song.meta,
        beatport: { id: a.id, state: "linked" },
      })(song),
    ),
    [a.id],
  );
  assert.deepEqual(match(copy)({ ...song, title: "Silver Map (Edit)" }), []);
  assert.deepEqual(match(copy, { ...copy, title: "Something else" })(song), []);
  for (const fields of [
    { beatport: { id: a.id, state: "matched" } },
    { beatport: { id: a.id, state: "review" } },
    { meta: { ...copy.meta, BeatportID: "2222" } },
    { meta: { ...copy.meta, Mix: "Extended Mix" } },
    { privateTrack: true },
    { inheritedLock: true },
    { supplier: "another" },
    { friendPlay: {} },
  ])
    assert.deepEqual(match({ ...copy, ...fields })(song), []);
  assert.equal(
    listingIndex(
      savedListings({ sets: { list: { items: [a] } } }, undefined, [copy]),
    )(song)[0].label,
    a.label,
  );
});

test("links store only a valid numeric track id and discard tracking parameters", () => {
  assert.equal(
    parseListing(
      "https://www.beatport.com/track/silver-map/12345?utm_source=a#hi",
    ),
    "12345",
  );
  assert.equal(parseListing("https://beatport.com/de/track/-/89/"), "89");
  for (const url of [
    "https://beatport.com/track/-/00",
    "https://www.beatport.com/track/mash/12345678901",
    "https://beatport.com/playlist/x/1",
    "https://beatport.com.other.test/track/id/1",
    "https://beatport.com@domain.test/track/id/1",
    "https://beatport.com/track/y/1/more",
    "http://beatport.com/track/a/123",
    "javascript:0",
  ])
    assert.equal(parseListing(url), undefined);
  assert.throws(() => storePage("../1"));
});
