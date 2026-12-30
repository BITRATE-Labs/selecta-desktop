import test from "node:test";
import assert from "node:assert/strict";
import { decorate } from "../src/music.ts";
import { positions } from "../src/track-order.ts";
import {
  audioFormat,
  shownTitle,
  titleParts,
  trackColor,
} from "../src/track-columns.ts";

test("format shows the codec with its bitrate or rate, best first", () => {
  const row = (path, Kind, BitRate, SampleRate, BitsPerSample) => ({
    path,
    meta: { Kind, BitRate, SampleRate, BitsPerSample },
  });
  const rows = [
    row("a.flac", "FLAC File", "0", "96000", "24"),
    row("a.wav", "WAV", "2116", "44100", "24"),
    row("a.wav", "WAV", "1411", "44100", "16"),
    row("a.m4a", "Apple Lossless audio file", "900", "44100"),
    row("a.wav"),
    // Our own count can have some of the tags in it. The average of a VBR.
    row("a.mp3", "MP3", "331", "44100"),
    row("a.m4a", "M4A", "256000", "44100", "16"),
    row("a.mp3", "MP3 File", "243.6"),
    row("a.mp3"),
    row("", "Streaming", "128"),
    row(""),
  ];
  assert.deepEqual(
    rows.map((r) => audioFormat(r).label),
    [
      "FLAC 96/24",
      "WAV 44.1/24",
      "WAV 44.1",
      "ALAC 44.1",
      "WAV",
      "MP3 320",
      "AAC 256",
      "MP3 244",
      "MP3",
      "Streaming",
      "",
    ],
  );
  const values = rows.map((r) => audioFormat(r).quality).reverse();
  const same = values.map(() => "");
  assert.deepEqual(
    [...positions({ titles: same, ids: same, values, descending: true })],
    [...values.keys()].reverse().filter(Boolean).concat(0),
  );
});

test("colours by name and as Rekordbox's XML writes them", () => {
  const xml = "FF007F FF0000 FFA500 FFFF00 00FF00 25FDE9 0000FF 660099";
  const names = "Pink Red Orange Yellow Green Aqua Blue Purple".split(" ");
  assert.deepEqual(
    xml.split(" ").map((rgb) => trackColor("0x" + rgb).name),
    names,
  );
  for (const name of names) assert.equal(trackColor(name).name, name);
  assert.equal(trackColor("0xFF8833").name, "Orange");
  for (const none of [undefined, "", "0", "Teal"])
    assert.equal(trackColor(none), undefined);
});

test("a mix name kept apart is in the title once", () => {
  const title = (title, Mix) => shownTitle({ title, meta: { Mix } });
  assert.equal(title("Dawn", "Extended Mix"), "Dawn (Extended Mix)");
  assert.equal(title("Dawn", "(VIP)"), "Dawn (VIP)");
  assert.equal(
    title("Dawn (Extended Mix)", "extended mix"),
    title("Dawn (Extended Mix)"),
  );
  assert.equal(title("Dawn - VIP", "VIP"), "Dawn - VIP");
  assert.equal(title("Viper", "VIP"), "Viper (VIP)");
  for (const none of [undefined, "", " ", "-"])
    assert.equal(title("Dawn", none), "Dawn");
});

test("only plain original and extended labels disappear from the list", () => {
  for (const [title, mix, base, versions, detail] of [
    ["North (Original Mix)", "", "North", ["Original Mix"], ""],
    ["North [EXTENDED MIX]", "", "North", ["EXTENDED MIX"], ""],
    ["North", "extended mix", "North", ["extended mix"], ""],
    ["North - Extended Mix", "Extended Mix", "North", ["Extended Mix"], ""],
    ["North Extended Mix", "Extended Mix", "North", ["Extended Mix"], ""],
    ["North Extended Mix", "", "North Extended Mix", [], ""],
    [
      "North (At Last) (Example Extended Mix)",
      "Extended Mix",
      "North (At Last)",
      ["Example Extended Mix"],
      " (Example Extended Mix)",
    ],
    [
      "North [Example Edit] (Delta Remix) (Original Mix)",
      "",
      "North",
      ["Example Edit", "Delta Remix", "Original Mix"],
      " (Example Edit) (Delta Remix)",
    ],
    [
      "North (At Last)",
      "Alternate take",
      "North (At Last)",
      ["Alternate take"],
      " (Alternate take)",
    ],
    [
      "North (feat. Example) (VIP)",
      "",
      "North (feat. Example)",
      ["VIP"],
      " (VIP)",
    ],
    [
      "North (Return) - Festival Edit",
      "",
      "North (Return)",
      ["Festival Edit"],
      " (Festival Edit)",
    ],
    ["North (Instrumental)", "", "North", ["Instrumental"], " (Instrumental)"],
    ["North (I Wait)", "", "North (I Wait)", [], ""],
    ["North (Original Mix) Again", "", "North (Original Mix) Again", [], ""],
    ["North (feat. Night Mix)", "", "North (feat. Night Mix)", [], ""],
    ["North [Original Mix)", "", "North [Original Mix)", [], ""],
    ["(Extended Mix)", "", "(Extended Mix)", [], ""],
  ]) {
    const song = { title, artist: "Example", meta: { Mix: mix } };
    const saved = JSON.stringify(song);
    assert.deepEqual(
      titleParts(song),
      { title: base, versions, detail },
      title,
    );
    assert.equal(JSON.stringify(song), saved);
    if (versions.length)
      assert.ok(
        shownTitle(song).toLowerCase().includes(versions[0].toLowerCase()),
      );
  }
});

test("a track is from its first linked library, or else from a folder", () => {
  const song = (id, path = id + ".mp3") => ({ id, path, title: id });
  const item = { fields: {}, cues: [], tempos: [], markers: [], issue: "" };
  const link = (...ids) => ({
    items: Object.fromEntries(ids.map((id) => [id, item])),
    lists: [],
  });
  const { songs } = decorate({
    songs: ["both", "serato", "own", "demo"].map((id) => song(id)),
    demos: ["demo"],
    catalog: {
      local: {},
      playlists: [{ key: "mine-1", ids: ["ref:beatport:7"] }],
      jumps: [],
      linked: link("both"),
      collections: { serato: { link: link("both", "serato") } },
    },
  });
  assert.deepEqual(
    songs.map((s) => [s.id, s.from?.name]),
    [
      ["both", "Rekordbox"],
      ["serato", "Serato"],
      ["own", "Folders"],
      ["demo", undefined],
      ["ref:beatport:7", "Beatport"],
    ],
  );
});
