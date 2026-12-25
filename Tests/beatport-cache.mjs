// Beatport playlists read from Rekordbox's cache, as the library shows them.
// node Tests/beatport-cache.mjs            notes, order and a timed large account
// node Tests/beatport-cache.mjs work/lab   also writes an isolated lab profile
// All names and numbers are generated.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";
import {
  attachBeatport,
  syncedPlaylist,
  localBeatportLists,
  notCached,
} from "../src/beatport-data.ts";

const day = Date.UTC(2026, 8, 13, 12) / 1000;
const row = (id, seconds = 200) => ({
  id: String(id),
  title: "Tone " + id,
  artist: "Lab",
  label: "",
  key: "4A",
  bpm: 140,
  isrc: "",
  seconds,
});
const shelf = (sets) => ({ pinned: {}, files: {}, sets });
const view = (sets, songs = []) =>
  attachBeatport({ songs, catalog: { beatport: shelf(sets) } }).beatport;

const small = view({
  "bp-playlist-5": { key: "bp-playlist-5", name: "Zeta", items: [row(1)] },
  "bp-rekordbox-7": {
    key: "bp-rekordbox-7",
    name: "Alpha",
    items: [row(1), row(2)],
    listed: 3,
    cached: day,
  },
  "bp-rekordbox-8": {
    key: "bp-rekordbox-8",
    name: "Aardvark",
    items: [],
    listed: 9,
  },
  "bp-rekordbox-9": {
    key: "bp-rekordbox-9",
    name: "Beta",
    items: [row(3)],
    listed: 1,
    cached: day,
  },
});
assert.deepEqual(
  small.lists.map((l) => [l.name, l.note, l.warning]),
  [
    ["Alpha", "From Rekordbox · cached 13 Sep 2026", "2 of 3 tracks cached"],
    ["Beta", "From Rekordbox · cached 13 Sep 2026", undefined],
    ["Zeta", undefined, undefined],
    ["Aardvark", undefined, "Only the playlist name is cached."],
  ],
);
assert.deepEqual(small.lists.map(notCached), [false, false, false, true]);
// Rows without a local file are the existing missing markers.
assert.equal(
  small.byId.get("2").unavailable,
  "Download or locate this Beatport track",
);

// Switching from a cache record to the account copy must preserve the
// selected list without guessing between identical names.
const cached = { key: "bp-rekordbox-7", name: "Night", listed: 3, items: [] };
const copy = (id, name = "Night", listed = 3) => ({
  key: "bp-playlist-" + id,
  name,
  listed,
  items: [],
});
const synced = (...rows) =>
  syncedPlaylist(cached, Object.fromEntries(rows.map((r) => [r.key, r])));
assert.equal(synced(copy(7, "Renamed")), "bp-playlist-7");
assert.equal(synced(copy(7, "Night", 5)), "bp-playlist-7");
assert.equal(synced(copy(7, "Other", 9)), undefined);
assert.equal(synced(copy(8, "NIGHT")), "bp-playlist-8");
assert.equal(synced(copy(8), copy(9)), undefined);
assert.equal(synced(cached, copy(8)), undefined);

// A large account: about 150 playlists and 11,000 slots, a third of them
// never cached, every fourth cached one stale, a fifth of the tracks local.
const pool = 6000,
  first = 7100000;
const playlists = Array.from({ length: 152 }, (_, p) => {
  const listed = 36 + ((p * 13) % 128);
  const cached = p % 10 >= 3;
  const rows = !cached ? 0 : p % 4 === 0 ? listed - 1 - (p % 9) : listed;
  const ids = Array.from(
    { length: rows },
    (_, t) => first + ((p * 37 + t * 11) % pool),
  );
  return {
    id: 9300000 + p,
    name: "Generated set " + (p + 1),
    listed,
    cached,
    ids,
  };
});
const local = (id) => id % 5 === 0;
const sets = Object.fromEntries(
  playlists.map((p) => [
    "bp-rekordbox-" + p.id,
    {
      key: "bp-rekordbox-" + p.id,
      name: p.name,
      items: p.ids.map((id) => row(id, local(id) ? 1 : 200)),
      listed: p.listed,
      ...(p.cached ? { cached: day } : {}),
    },
  ]),
);
const songs = [];
for (let i = 0; i < pool; i++) {
  const id = first + i;
  if (local(id))
    songs.push({
      id: "rb:" + id,
      title: "Tone " + id,
      artist: "Lab",
      key: "4A",
      path: `C:\\Lab\\${id}_Tone ${id}.wav`,
      marks: { grid: 0, cue: 0, drop: 0, bpm: 140 },
      meta: { BeatportID: String(id), TotalTime: "1" },
    });
}
for (let i = 0; songs.length < 18556; i++)
  songs.push({
    id: "rb:x" + i,
    title: "Local " + i,
    artist: "Local sample",
    path: `C:\\Lab\\Local ${i}.wav`,
    marks: { grid: 0, cue: 0, drop: 0, bpm: 140 },
    meta: { TotalTime: "1" },
  });
const slots = playlists.reduce((n, p) => n + p.ids.length, 0);
// Processor time: other programs on a busy computer do not count.
const spent = () => {
  const { user, system } = process.cpuUsage();
  return (user + system) / 1000;
};
const started = spent();
const lib = attachBeatport({ songs, catalog: { beatport: shelf(sets) } });
const attached = spent();
const counts = localBeatportLists(
  lib,
  new Map(lib.songs.map((s) => [s.id, s])),
);
const done = spent();
const ready = counts.reduce((n, l) => n + l.ready, 0);
assert.equal(counts.length, 152);
assert.equal(
  counts.reduce((n, l) => n + l.entries, 0),
  slots,
);
assert.ok(ready > 0 && ready < slots);
assert.equal(
  lib.beatport.lists.filter(notCached).length,
  playlists.filter((p) => !p.cached).length,
);
assert.equal(
  lib.beatport.lists.filter((l) => l.note && l.warning).length,
  playlists.filter((p) => p.cached && p.ids.length !== p.listed).length,
);
console.log(
  `Beatport cache · ${counts.length} playlists, ${slots} slots, ${ready} ready, ` +
    `${songs.length} library rows · attach ${(attached - started).toFixed(0)} ms, ` +
    `counts ${(done - attached).toFixed(0)} ms`,
);
assert.ok(done - started < 1500, "Library projection is too slow");

// Optional: the same account as files for the debug app, in an isolated
// profile. Nothing here touches Rekordbox's own folders.
const lab = process.argv[2];
if (lab) {
  const data = path.resolve(lab, "Data");
  assert.ok(!fs.existsSync(data), "Use a new lab folder");
  const cache = path.join(data, "Imports", "rekordbox-beatport");
  const music = path.join(data, "Lab music");
  fs.mkdirSync(cache, { recursive: true });
  fs.mkdirSync(music);
  fs.writeFileSync(path.join(data, ".isolated"), "");
  // A release build has no sign-in; this feature must not need it.
  fs.writeFileSync(
    path.join(data, "features.json"),
    JSON.stringify({ beatport_signin: false }),
  );
  const esc = (s) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
  fs.writeFileSync(
    path.join(cache, "upl"),
    '<?xml version="1.0" encoding="UTF-8"?>\n<rekordbox>\n' +
      playlists
        .map(
          (p) =>
            `  <Playlist playlist_id="${p.id}" track_count="${p.listed}" artwork_url="" duration="0" title="${esc(p.name)}" release_date="2026-09-13T12:00:00+00:00">\n` +
            '    <ArtistItem item_id="0" name="" artwork_url=""/>\n  </Playlist>\n',
        )
        .join("") +
      "</rekordbox>\n",
  );
  const keys = ["F Minor", "Ab Minor", "D Major", "Eb Minor", "G Minor"];
  for (const p of playlists.filter((p) => p.cached)) {
    const file = path.join(cache, "plt" + p.id);
    fs.writeFileSync(
      file,
      '<?xml version="1.0" encoding="UTF-8"?>\n<rekordbox>\n' +
        p.ids
          .map(
            (id) =>
              `  <Tracks track_id="${id}" album="" artist="Lab" duration="${local(id) ? 1000 : 200000 + (id % 90) * 1000}" title="Tone ${id}" key="${keys[id % 5]}" bpm="${124 + (id % 30)}" mix_name="" label="Generated" allowStreaming="1"><ArtistItem item_id="1" name="Lab" artwork_url=""/></Tracks>\n`,
          )
          .join("") +
        "</rekordbox>\n",
    );
    fs.utimesSync(file, day, day);
  }
  // One-second generated tones for the local fifth of the pool.
  const wav = (n) => {
    const rate = 16000,
      body = Buffer.alloc(rate * 2);
    for (let i = 0; i < rate; i++)
      body.writeInt16LE(
        Math.round(
          3000 * Math.sin((2 * Math.PI * (140 + (n % 23) * 20) * i) / rate),
        ),
        i * 2,
      );
    body.writeInt16LE(n % 30000, 0);
    const head = Buffer.alloc(44);
    head.write("RIFF", 0);
    head.writeUInt32LE(36 + body.length, 4);
    head.write("WAVEfmt ", 8);
    head.writeUInt32LE(16, 16);
    head.writeUInt16LE(1, 20);
    head.writeUInt16LE(1, 22);
    head.writeUInt32LE(rate, 24);
    head.writeUInt32LE(rate * 2, 28);
    head.writeUInt16LE(2, 32);
    head.writeUInt16LE(16, 34);
    head.write("data", 36);
    head.writeUInt32LE(body.length, 40);
    return Buffer.concat([head, body]);
  };
  // A small Rekordbox XML export of those files, found in the profile's
  // Imports folder, so the lab needs no database reader.
  const tracks = [];
  for (let i = 0; i < pool; i++) {
    const id = first + i;
    if (!local(id)) continue;
    const file = path.join(music, `${id}_Tone ${id}.wav`);
    fs.writeFileSync(file, wav(id));
    const uri = "file://localhost/" + encodeURI(file.replace(/\\/g, "/"));
    // The file, and Rekordbox's streaming row for the same Beatport track.
    tracks.push(
      `<TRACK TrackID="${id}" Name="Tone ${id}" Artist="Lab" TotalTime="1" AverageBpm="140.00" Tonality="Fm" Location="${esc(uri)}"/>`,
      `<TRACK TrackID="9${id}" Name="Tone ${id}" Artist="Lab" TotalTime="1" Location="file://localhost/v4/catalog/tracks/${id}/"/>`,
    );
  }
  const ids = tracks
    .filter((t, i) => i % 2 === 0)
    .map((t) => /TrackID="(\d+)"/.exec(t)[1]);
  const nodes = Array.from({ length: 24 }, (_, n) => {
    const part = ids.slice(n * 40, n * 40 + 40);
    return (
      `<NODE Name="Rekordbox set ${n + 1}" Type="1" KeyType="0" Entries="${part.length}">` +
      part.map((k) => `<TRACK Key="${k}"/>`).join("") +
      "</NODE>"
    );
  });
  fs.writeFileSync(
    path.join(data, "Imports", "rekordbox.xml"),
    '<?xml version="1.0" encoding="UTF-8"?>\n<DJ_PLAYLISTS Version="1.0.0">' +
      '<PRODUCT Name="Selecta Lab fixture" Version="1"/>' +
      `<COLLECTION Entries="${tracks.length}">${tracks.join("\n")}</COLLECTION>` +
      `<PLAYLISTS><NODE Type="0" Name="ROOT" Count="${nodes.length}">${nodes.join("")}</NODE></PLAYLISTS>` +
      "</DJ_PLAYLISTS>\n",
  );
  console.log("Lab profile written to " + data);
}
