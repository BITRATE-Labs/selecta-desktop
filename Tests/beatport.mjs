import assert from "node:assert/strict";
import {
  attachBeatport,
  isReady,
  localHint,
  needsReview,
  localBeatportLists,
  unreadId,
} from "../src/beatport-data.ts";
import { localOptions, reviewWarning } from "../src/beatport-matches.ts";

const id = "9412345";
const first = "a".repeat(64),
  second = "b".repeat(64);
const reference = {
  id,
  title: "After Hours (Original Mix)",
  artist: "Selecta Lab",
  seconds: 129,
  isrc: "AA0002688800",
};
const example = (token) => ({
  id: token,
  title: "After Hours",
  artist: "Selecta Lab",
  path: "local-" + token + ".wav",
  meta: { TotalTime: "129", ISRC: reference.isrc, BeatportTag: id },
});
const a = example(first),
  b = example(second);
function set(songs, pin, recording = reference) {
  const shelf = {
    pinned: pin === undefined ? {} : { [id]: pin },
    files: {},
    sets: {
      "bp-playlist-100": {
        key: "bp-playlist-100",
        name: "Private set",
        items: [recording, recording],
      },
    },
  };
  const { beatport: view } = attachBeatport({
    songs,
    catalog: { beatport: shelf },
  });
  assert.equal(view.tracks.length, 1);
  const track = view.byId.get(id);
  assert.deepEqual(view.lists[0].ids, [track.id, track.id]);
  return track;
}
assert.equal(set([a]).id, first);
// The Rust worker has already measured these two files. The selected
// recording stays local and bound to exact bytes for every occurrence.
const lossless = {
  ...b,
  path: "track 08.flac",
  meta: { TotalTime: "129", ISRC: reference.isrc, Kind: "FLAC" },
};
const auto = (overrides = {}, option = lossless) =>
  attachBeatport({
    songs: [a, option],
    catalog: {
      beatport: {
        pinned: {},
        files: {},
        automatic: {
          [id]: { edit: second, anchor: first, reason: "audio", offset: 0 },
        },
        sets: {
          night: { key: "night", name: "Night", items: [reference, reference] },
        },
        ...overrides,
      },
    },
  });
assert.equal(auto().beatport.byId.get(id).id, second);
assert(needsReview(auto({ review: [id] }).beatport.byId.get(id)));
assert.equal(
  auto({ review: [id], pinned: { [id]: first } }).beatport.byId.get(id).id,
  first,
);
assert.deepEqual(auto().beatport.lists[0].ids, [second, second]);
assert.equal(auto().beatport.byId.get(id).beatport.state, "matched");
assert.equal(auto({ pinned: { [id]: first } }).beatport.byId.get(id).id, first);
assert.equal(
  auto({ pinned: { [id]: null } }).beatport.byId.get(id).beatport.state,
  "separate",
);
assert.equal(
  auto({ unavailable: [second] }).beatport.byId.get(id).beatport.state,
  "offline",
);
assert.equal(auto().songs.length, 2);
const bare = {
  ...lossless,
  artist: "",
  path: "After Hours.wav",
  meta: { TotalTime: "129", Kind: "WAV" },
};
const credit = (reason) => ({
  automatic: {
    [id]: {
      edit: second,
      anchor: first,
      reason,
      offset: 0,
      credit: "Selecta Lab",
    },
  },
});
assert.equal(auto(credit("audio"), bare).beatport.byId.get(id).id, second);
assert.equal(
  auto(credit("audio"), bare).beatport.byId.get(id).artist,
  "Selecta Lab",
);
assert.equal(bare.artist, "");
assert(needsReview(auto(credit("details"), bare).beatport.byId.get(id)));
assert(
  needsReview(
    auto(credit("audio"), {
      ...bare,
      artist: "Someone else",
    }).beatport.byId.get(id),
  ),
);
const collab = { ...a, artist: "Selecta Lab, Side Garden" };
const team = { ...reference, artist: "Side Garden; SELECTA LAB" };
assert.equal(set([collab], undefined, team).id, first);
assert(
  needsReview(
    set([collab], undefined, {
      ...reference,
      artist: "Selecta Lab Side Garden",
    }),
  ),
);
assert.equal(localOptions([collab])(team)[0].song.id, first);
assert.equal(reviewWarning(team, { artist: collab.artist }), "");
const formatted = { ...a, meta: { ...a.meta, ISRC: "aa-000-26-88800" } };
assert.equal(set([formatted]).id, first);
assert.equal(set([{ ...formatted, artist: "" }]).id, first);
assert(needsReview(set([{ ...a, meta: { ...a.meta, Mix: "Radio" } }])));
assert(needsReview(set([{ ...a, artist: "Selecta" }])));
const conflict = { ...a, path: "803452_Track.wav" };
assert(needsReview(set([conflict])));
assert.equal(set([conflict], first).id, first);
assert(needsReview(set([{ ...a, artist: "Selecta Lab Two" }])));
const matched = {
  ...a,
  meta: { ...a.meta, BeatportID: id, BeatportState: "matched" },
};
const different = { ...reference, artist: "Selecta" };
assert(needsReview(set([matched], undefined, different)));
assert.equal(set([matched], first, different).id, first);
for (const songs of [
  [a, b],
  [b, a],
]) {
  assert.equal(set(songs, second).id, second);
  assert.equal(set(songs, null).beatport.state, "separate");
  const result = set(songs);
  assert(
    result.unavailable && needsReview(result) && result.id.startsWith("bp:"),
  );
}
for (const change of [
  { title: "After Hours (Radio Edit)" },
  { isrc: "ZZ0001111111" },
  { seconds: 105 },
  { artist: "Another artist" },
]) {
  const ref = { ...reference, ...change };
  assert(needsReview(set([a], undefined, ref)));
  assert.equal(set([a], first, ref).id, first);
}
const off = {
  ...b,
  id: "rb:4",
  meta: { BeatportID: id, BeatportState: "offline" },
  unavailable: "Offline",
};
assert.equal(set([a, off], first).id, "rb:4");
assert.equal(set([b], first).beatport.state, "offline");
assert.equal(set([{ ...a, remote: true }]).beatport.state, "missing");
assert.equal(set([{ ...a, meta: {} }]).beatport.state, "missing");
assert(!a.beatport);
const renamed = { ...a, path: "Music/renamed.wav", meta: { TotalTime: "128" } };
const duplicate = { ...renamed, id: "rb:48", path: "music\\Renamed.wav" };
const other = {
  ...b,
  path: "8200045_After Hours.wav",
  meta: { TotalTime: "130" },
};
const options = localOptions([renamed, duplicate, other])(reference);
assert.deepEqual(
  options.map((o) => [o.song.id, o.reason, o.other]),
  [
    [first, "Track details", undefined],
    [second, "Track details", "8200045"],
  ],
);
assert.equal(
  set([renamed]).beatport.state,
  "missing",
  "A suggestion must never change routing",
);
assert.equal(localOptions([renamed], { 800001: first })(reference).length, 0);
assert.equal(localOptions([other])(reference, second).length, 0);
for (const diff of [
  { artist: "Selecta" },
  { title: "After Hours (Extended)" },
  { seconds: 0 },
  { seconds: 131 },
]) {
  assert.deepEqual(localOptions([renamed])({ ...reference, ...diff }), []);
}
for (const diff of [
  { remote: true },
  { unavailable: "Offline" },
  { meta: { TotalTime: "128", Mix: "Radio" } },
  { meta: { TotalTime: "128", ISRC: "ZZ0001111111" } },
  {
    meta: { TotalTime: "128", BeatportState: "matched", BeatportID: "801234" },
  },
])
  assert.deepEqual(localOptions([{ ...renamed, ...diff }])(reference), []);
const byCode = localOptions([
  {
    ...renamed,
    title: "Reissued",
    meta: { TotalTime: "129", ISRC: "aa-000-26-88800" },
  },
])(reference);
assert.equal(byCode[0].reason, "Recording code");
assert.equal(localOptions([a])(reference)[0].reason, "Catalog number");
const copy = {
  title: a.title,
  duration: "128",
  isrc: "AA-000-26-88800",
  catalog: id,
};
assert.equal(reviewWarning(reference, copy), "");
assert.match(
  reviewWarning(reference, { ...copy, artist: "Selecta" }),
  /artist/i,
);
assert.equal(reviewWarning(reference, { ...copy, artist: "SELECTA LAB" }), "");
assert.match(
  reviewWarning(reference, { ...copy, title: "After Hours (Club Edit)" }),
  /mix differs/,
);
assert.match(
  reviewWarning(reference, { ...copy, duration: "135", isrc: "BB0002688800" }),
  /ISRC.*Length/,
);
assert.match(
  reviewWarning(reference, { ...copy, tag: id, prefix: "803452" }),
  /#803452.*#9412345/,
);
assert.deepEqual(
  localOptions([
    {
      ...a,
      title: "Not the song",
      path: "803452_Track.wav",
      meta: { BeatportTag: id },
    },
  ])(reference),
  [],
);
// Songs of a linked library: the number is only in the file name.
const linkedRow = (more = {}) => ({
  ...renamed,
  id: "rb:7",
  nativeRow: "rb:7",
  path: "C:\\Music\\" + id + "_After Hours.aiff",
  ...more,
});
const numbered = linkedRow();
assert(isReady(set([numbered])), "number, title, artist and length agree");
assert.equal(set([numbered]).id, "rb:7");
assert.equal(set([numbered]).beatport.state, "matched");
assert.equal(set([numbered], null).beatport.state, "separate");
// The library's own row of the same file wins over the linked one.
assert.equal(set([numbered, { ...renamed, path: numbered.path }]).id, first);
for (const [why, rows] of [
  ["untagged", [linkedRow({ artist: "", title: id + "_After Hours" })]],
  ["another mix", [linkedRow({ title: "After Hours (Radio Edit)" })]],
  ["another length", [linkedRow({ meta: { TotalTime: "140" } })]],
  ["two files", [numbered, linkedRow({ id: "rb:8", path: id + "-x.wav" })]],
  ["offline", [linkedRow({ unavailable: "Offline" })]],
]) {
  assert.equal(set(rows).beatport.state, "missing", why);
  if (why !== "offline")
    assert.equal(localOptions(rows)(reference)[0].reason, "Catalog number");
}
assert.deepEqual(
  attachBeatport({
    songs: [numbered],
    catalog: {
      beatport: { pinned: {}, files: {}, review: [id], sets: shelfOf() },
    },
  }).beatport.byId.get(id).beatport.state,
  "review",
);
function shelfOf() {
  return { a: { key: "a", name: "A", items: [reference] } };
}
// Likely copies: one artist in common, or an untagged file named after both.
for (const row of [
  { ...renamed, artist: "Selecta Lab & Side Garden" },
  { ...renamed, artist: "Side Garden feat. Selecta Lab" },
  { ...renamed, artist: "", title: "Selecta Lab - After Hours (Original Mix)" },
]) {
  assert.equal(localOptions([row])(reference)[0]?.reason, "Track details");
  assert.equal(set([row]).beatport.state, "missing", "never linked by itself");
}
assert.deepEqual(
  localOptions([{ ...renamed, artist: "", title: "After Hours" }])(reference),
  [],
);
// A playlist known by name only.
const named = attachBeatport({
  songs: [],
  catalog: {
    beatport: {
      pinned: {},
      files: {},
      sets: {
        "bp-playlist-31": { key: "bp-playlist-31", name: "New", items: [] },
        "bp-playlist-32": {
          key: "bp-playlist-32",
          name: "Really empty",
          items: [],
          listed: 0,
        },
        "bp-rekordbox-33": {
          key: "bp-rekordbox-33",
          name: "Name only",
          items: [],
        },
      },
    },
  },
}).beatport.lists;
assert.deepEqual(
  named.map((l) => [l.name, l.note, unreadId(l)]),
  [
    ["New", "Not read yet", "31"],
    ["Really empty", undefined, undefined],
    ["Name only", undefined, "33"],
  ],
);
const zero = { "On disk": 0, "Possible copies": 0, Review: 0 };
const tell = (songs, ready = zero, linkedFailed = false) =>
  localHint({ songs }, { ready, linkedFailed });
assert.match(tell([], { ...zero, "On disk": 4 }, true), /Rekordbox/);
assert.equal(tell([renamed], { ...zero, "On disk": 4 }), undefined);
assert.equal(tell([renamed], null), undefined);
assert.equal(tell([renamed], { ...zero, "Possible copies": 2 }), undefined);
assert.match(tell([]), /^No local songs$/);
assert.match(tell([renamed]), /^None of your 1 songs match$/);
assert.match(tell([{ ...renamed, unavailable: "Offline" }]), /drive/);
const streamed = ["/v4/catalog/tracks/7/", "soundcloud:tracks:7"].map(
  (path) => ({
    ...renamed,
    path,
    unavailable: "This entry needs a supported local audio file",
  }),
);
assert.match(tell([...streamed, renamed]), /^None of your 1 songs match$/);
assert.match(tell(streamed), /^No local songs$/);
const oneReady = { id: "first", beatport: { id: "1" } };
const oneMissing = {
  id: "second",
  beatport: { id: "2" },
  unavailable: "No file",
};
const list = {
  name: "Test",
  ids: ["first", "other", "second", "first"],
  folder: ["Practice"],
};
const sources = localBeatportLists(
  {
    beatport: {
      lists: [
        {
          key: "bp",
          name: "Saved",
          ids: ["first", "first"],
          folder: ["Beatport"],
        },
      ],
      byId: new Map([
        ["1", oneReady],
        ["2", oneMissing],
      ]),
    },
    catalog: {
      playlists: [
        { ...list, key: "mine" },
        { ...list, key: "onlyLocal", ids: ["other"] },
      ],
      linked: { lists: [{ ...list, key: "imported" }] },
    },
  },
  new Map([
    ["first", oneReady],
    ["second", oneMissing],
    ["other", { id: "other" }],
  ]),
);
assert.deepEqual(
  sources.map((s) => [s.key, s.entries, s.ready, s.path]),
  [
    ["bp", 2, 2, "Beatport"],
    ["mine", 3, 2, "My playlists / Practice"],
    ["imported", 3, 2, "Rekordbox / Practice"],
  ],
);
console.log(
  "Beatport · repeated playlist slots, explicit and detached copies, missing files, ambiguous IDs and differing edits.",
);
