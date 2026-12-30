import test from "node:test";
import assert from "node:assert/strict";
import {
  spotifyExport,
  spotifyTrack,
  readSpotifyExports,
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
  const lists = await readSpotifyExports([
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
  await assert.rejects(readSpotifyExports([{ size: 34e6 }]), /32 MB/);
});
test("CSV reads quoted credits, embedded newlines and lengths, validates input", () => {
  const [list] = spotifyExport(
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
    assert.throws(() => spotifyExport(s, "a.csv"));
  assert.throws(() => spotifyExport("[]"));
});
test("matches reject other versions, inconsistent codes, streamed and private rows, and guesses from title alone", () => {
  const matches = lookup(
    local,
    { ...local, id: "1".repeat(64), title: title + " (Extended Mix)" },
    { ...local, id: "a".repeat(64), privateTrack: true },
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
