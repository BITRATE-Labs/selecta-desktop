import test from "node:test";
import { File } from "node:buffer";
import assert from "node:assert/strict";
import {
  playlistExport,
  spotifyTrack,
  tidalTrack,
  readPlaylistExports,
} from "../src/spotify-playlists.ts";
import { playlistLookup, playlistRequest } from "../src/spotify-matches.ts";

const code = "A23b56789C1234567890dy";
const title = "Across Glass",
  artist = "Test Artist",
  isrc = "ZZ1231234567";
const track = {
  trackName: title,
  artistName: artist,
  trackUri: "spotify:track:" + code,
};
const row = { title, artist, spotify: code, isrc, seconds: 173 };
const local = {
  id: "d".repeat(64),
  artist,
  title: title + " (Original Mix)",
  meta: { ISRC: isrc, TotalTime: "174" },
};
const lookup = (...songs) => playlistLookup({ songs, demos: [] });

test("TIDAL exports retain repeats and recording codes without retaining URLs or user fields", async () => {
  const rows = [
    "title,artist,album,isrc,platform,trackId,duration,addedDate,addedBy,url",
    [
      title,
      artist,
      "",
      isrc,
      "TIDAL",
      "459",
      "173.5",
      "",
      "unused",
      "https://tidal.com/browse/track/459?ref=discard",
    ].join(","),
    [
      title + " (VIP)",
      artist,
      "",
      "",
      "tidal",
      "",
      "186",
      "",
      "unused",
      "https://listen.tidal.com/album/628/track/460/",
    ].join(","),
    [title, artist, "", isrc, "tidal", "459", "173.5", "", "unused", ""].join(
      ",",
    ),
  ];
  const [list] = await readPlaylistExports([
    new File([rows.join("\r\n")], "Collection.csv"),
  ]);
  const expected = { title, artist, tidal: "459", isrc, seconds: 173.5 };
  assert.deepEqual(list.tracks, [
    expected,
    { title: title + " (VIP)", artist, tidal: "460", seconds: 186 },
    expected,
  ]);
  const matches = list.tracks.map(lookup(local));
  assert.deepEqual(
    matches.map((r) => r.selected?.reason),
    ["Recording code", undefined, "Recording code"],
  );
  const request = await playlistRequest(
    list.name,
    matches,
    async (id) => id,
    false,
  );
  assert.deepEqual(request.ids, [local.id, "ref:tidal:460", local.id]);
  assert.deepEqual(request.labels["ref:tidal:460"], {
    title: title + " (VIP)",
    artist,
    seconds: "186",
  });
  assert.doesNotMatch(JSON.stringify(request), /discard|unused|https:/);
  assert.equal(
    lookup({ ...local, meta: { TIDALID: "459" } })(expected).selected.reason,
    "TIDAL ID",
  );
  for (const meta of [{ TIDALID: "478" }, { TotalTime: "182" }])
    assert.equal(lookup({ ...local, meta })(expected).picks.length, 0);
});

test("playlist CSV only trusts specific TIDAL tracks and explicit platform IDs", () => {
  const csv = (row, delimiter = ",") =>
    playlistExport(
      [
        ["Title", "Artist", "Platform", "trackId", "url", "duration ms"],
        ["A", "B", ...row, "100200"],
      ]
        .map((fields) => fields.join(delimiter))
        .join("\n"),
      "test.csv",
    )[0].tracks[0];
  for (const d of [",", "\t", ";", "|"])
    assert.deepEqual(csv(["tidal", "923", ""], d), {
      title: "A",
      artist: "B",
      tidal: "923",
      seconds: 100.2,
    });
  for (const entry of [
    ["", "923", ""],
    ["other", "923", "https://tidal.com/track/923"],
    ["tidal", "923", "https://tidal.com/track/602"],
    ["tidal", "0", ""],
    ["tidal", "1?bad", ""],
    ["tidal", "", "https://tidal.com.bad/track/923"],
  ])
    assert.equal(csv(entry).tidal, undefined);
  assert.equal(tidalTrack("tidal:track:98"), "98");
  for (const link of [
    "https://tidal.com/album/98",
    "https://tidal.com/track/98/download",
    "https://other.invalid/?u=https://tidal.com/track/98",
    "tidal:track:0001",
  ])
    assert.equal(tidalTrack(link), undefined);
});

test("account export keeps repeat order and exact case, no playlist episode, link or account data", async () => {
  const contents = JSON.stringify({
    playlists: [
      {
        name: "Summer",
        owner: "unused",
        items: [
          { track },
          { episode: {} },
          { track: { trackName: "Local only" } },
          { track },
        ],
      },
      { name: "Second", items: [] },
    ],
  });
  const lists = await readPlaylistExports([
    new File(["\uFEFF" + contents], "Playlist1.json"),
  ]);
  assert.deepEqual(lists, [
    {
      name: "Summer",
      tracks: [
        { title, artist, spotify: code },
        { title: "Local only", artist: "" },
        { title, artist, spotify: code },
      ],
      skipped: 1,
    },
    { name: "Second", tracks: [], skipped: 0 },
  ]);
  assert.equal(
    spotifyTrack("https://open.spotify.com/intl-en/track/" + code + "?si=x"),
    code,
  );
  for (const prefix of [
    "spotify:playlist:",
    "https://open.spotify.com.bad/track/",
    "http://open.spotify.com/track/",
    "spotify:track:0",
  ])
    assert.equal(spotifyTrack(prefix + code), undefined);
  await assert.rejects(readPlaylistExports([{ size: 34e6 }]), /32 MB/);
});
test("CSV reads quoted credits, embedded newlines and lengths, validates input", () => {
  const [list] = playlistExport(
    "Track URI,Track Name,Artist Name(s),ISRC,Duration (ms)\r\nspotify:track:" +
      code +
      ',"Word, ""two""\nend","One;Two",ZZ-123-12-34567,173000\r\n,,,',
    "Night.csv",
  );
  assert.deepEqual(list, {
    name: "Night",
    tracks: [
      {
        title: 'Word, "two" end',
        artist: "One, Two",
        spotify: code,
        isrc,
        seconds: 173,
      },
    ],
    skipped: 1,
  });
  for (const s of ['Title,Artist\n"x,Y', "unrelated,other\nx,y"])
    assert.throws(() => playlistExport(s, "a.csv"));
  assert.throws(() => playlistExport("[]"));
});
test("matches reject other versions, inconsistent codes, streamed and private rows, and guesses from title alone", () => {
  const matches = lookup(
    local,
    { ...local, id: "1".repeat(64), title: title + " (Extended Mix)" },
    { ...local, id: "a".repeat(64), privateTrack: true },
    { ...local, id: "2".repeat(64), inheritedLock: true },
    { ...local, id: "3".repeat(64), privateList: true },
    { ...local, id: "4".repeat(64), lockReason: "private" },
    { ...local, id: "b".repeat(64), remote: true },
    {
      ...local,
      id: "e".repeat(64),
      meta: { ...local.meta, SpotifyID: code.toLowerCase() },
    },
    { ...local, id: "7".repeat(64), meta: { ISRC: "ZZ9877654321" } },
  );
  assert.deepEqual(matches(row).picks, [
    { reason: "Recording code", song: local },
  ]);
  assert.equal(matches(row).selected.song, local);
  assert.equal(matches({ ...row, seconds: 180 }).picks.length, 0);
  assert.equal(matches({ title, artist: "" }).picks.length, 0);
  assert.equal(matches({ title, artist }).selected, undefined);
  assert.equal(
    lookup(local, { ...local, id: "f".repeat(64) })(row).selected,
    undefined,
  );
});
test("create resolves repeated choices once, leaves unrelated rows and Beatport suggestions unplayed", async () => {
  const bp = {
    ...local,
    id: "bp:183",
    beatport: { id: "183", state: "missing" },
    unavailable: "Missing",
  };
  const link = playlistLookup({
    songs: [],
    demos: [],
    beatport: { tracks: [bp] },
  })(row);
  assert.equal(link.selected, undefined);
  assert.equal(link.picks[0].reason, "Beatport");
  const exact = lookup(local)(row);
  let count = 0;
  const req = await playlistRequest(
    " Local ",
    [
      exact,
      link,
      exact,
      { ...link, selected: link.picks[0] },
      { row: { title, artist }, picks: [] },
    ],
    async (id) => {
      count++;
      return id;
    },
    false,
  );
  assert.equal(count, 1);
  assert.equal(req.name, "Local");
  assert.equal(req.private, false);
  assert.equal(req.local, true);
  assert.deepEqual(req.ids.slice(0, 4), [
    local.id,
    "ref:spotify:" + code,
    local.id,
    "ref:beatport:183",
  ]);
  assert.equal(req.labels[req.ids[1]].title, title);
  assert.equal(req.labels[req.ids[1]].seconds, "173");
  assert.match(req.ids[4], /^waiting:[a-f0-9]{16}$/);
  await assert.rejects(
    playlistRequest("A", [exact], async () => "no-file", false),
    /no longer available/,
  );
});
