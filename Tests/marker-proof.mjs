// node Tests/marker-proof.mjs [collection.json | Rekordbox.index ...]
// Run on copies in the same order before and after a change. Never open audio.
// The default fixture covers overlaps, hidden cues, loops and imported pads.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { sections } from "../src/anatomy.ts";
import { nativeRows } from "../src/catalog-rows.ts";
import { decorate, hotCue } from "../src/music.ts";
import { cueSnapshot } from "../src/room-cues.ts";
import { landmarks } from "../src/smart-snap.ts";
import { wavePoints } from "../src/wave-markers.ts";

function fixture() {
  const cue = (key, at, slot, name = "", end = null) => ({
    key,
    at,
    slot,
    name,
    end,
    kind: end == null ? "cue" : "loop",
  });
  const mine = {
    manual: false,
    cues: [cue("mine-a", 24000, 0), cue("mine-b", 36000, null, "Break", 42000)],
    hidden: ["hidden"],
    styles: { "mine-a": { ink: "gold", icon: "mark" } },
  };
  const source = {
    fields: {},
    cues: [
      cue("covered", 1000, 0),
      cue("hidden", 2000, null),
      cue("first", 24000, 2),
      cue("second", 24000, 2),
      cue("pair", 24000, null),
      cue("far", 48000, 15),
      cue("drop", 3072000, null, "Drop"),
    ],
  };
  return [
    {
      id: "a",
      marks: { bpm: 120, grid: 0, cue: 50, drop: 3072000 },
      has_grid: true,
      source,
      mine,
    },
    { id: "b", marks: { bpm: 174, grid: 0, cue: 0, drop: 0 } },
  ];
}

function read(path) {
  // The local index begins with a 64-hex fingerprint, then its JSON.
  const data = JSON.parse(
    readFileSync(path, "utf8").replace(/^[a-f0-9]{64}/, ""),
  );
  if (data.items) {
    // The compact index omits empty fields. The desktop's Exported reader
    // puts them back before passing the index to nativeRows.
    for (const item of Object.values(data.items)) item.cues ??= [];
    return nativeRows(data.items);
  }
  return decorate({ songs: data.entries, catalog: data.catalog, demos: [] })
    .songs;
}

function request(song) {
  const imported = song.source?.cues ?? [];
  const { marks, mine } = song;
  // Some collections have no length. Use a fixed comparison window, including
  // every cue. This measures cue selection, not the duration of the file.
  const last = [...imported, ...(mine?.cues ?? [])].reduce(
    (n, c) => Math.max(n, c.at, c.end ?? 0),
    Math.max(marks.cue, marks.drop),
  );
  const length = Math.max(
    Math.round((+song.meta?.TotalTime || 360) * 48000),
    Math.ceil(last) + 2,
  );
  return {
    marks,
    mine,
    imported,
    length,
    gridded: !!(song.has_grid || marks.grid || mine?.phrase_anchor != null),
  };
}

function run(songs, synthetic) {
  songs.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const cases = songs.map(request);
  const result = spawnSync(
    "cargo",
    [
      "run",
      "--locked",
      "--offline",
      "--quiet",
      "-p",
      "selecta-desk",
      "--example",
      "marker-proof",
    ],
    {
      windowsHide: true,
      encoding: "utf8",
      stdio: ["pipe", "pipe", "inherit"],
      maxBuffer: 128 * 1024 * 1024,
      input: cases.map((c) => JSON.stringify(c) + "\n").join(""),
    },
  );
  if (result.error) throw result.error;
  assert.equal(result.status, 0);
  const rows = result.stdout.trimEnd().split("\n").filter(Boolean);
  assert.equal(rows.length, songs.length);
  const digests = new Map();
  const save = (key, value) => {
    if (!digests.has(key)) digests.set(key, createHash("sha256"));
    digests.get(key).update(JSON.stringify(value)).update("\n");
  };
  let cues = 0,
    jumps = 0;
  for (const [i, raw] of rows.entries()) {
    const answer = JSON.parse(raw);
    const song = {
      ...songs[i],
      phrases: answer.markers,
      primary_drop: songs[i].mine?.primary_drop,
    };
    const d = cases[i];
    const all = [...d.imported, ...(song.mine?.cues ?? [])];
    if (synthetic && !i) {
      assert.deepEqual(answer.cues, [2, 3, 4, 5, 6, 7, 8]);
      assert.equal(answer.pads[0], 7);
      assert.equal(answer.pads[2], 2);
      assert.equal(answer.pads[15], 5);
      assert.equal(answer.jumps[0][2][1], 50);
      assert.equal(answer.jumps.find(([at]) => at === 24000)[2][2], 42000);
    }
    for (const [slot, n] of answer.pads.entries()) {
      if (hotCue(song, slot) !== all[n])
        throw Error("Pad disagreement on row " + i);
    }
    const wave = wavePoints(song.mine, song.source);
    assert.equal(wave.length, answer.cues.length, "Cue count on row " + i);
    const mem = landmarks(d, song, false);
    const steps = answer.jumps.map(([at]) => [
      mem.findLast((p) => p.at < at - 1)?.at,
      mem.find((p) => p.at > at + 1)?.at,
    ]);
    cues += answer.cues.length;
    jumps += answer.jumps.length;
    for (const [key, value] of Object.entries(answer)) save(key, value);
    save("marks", d.marks);
    save(
      "sections",
      sections(song.phrases, d.length, (60 * 48000) / d.marks.bpm).map(
        (s) => s.start,
      ),
    );
    save("room", cueSnapshot(song));
    save("screen", steps);
    save("wave", wave);
    save("snap", landmarks(d, song, true));
    save(
      "first",
      song.source ? nativeRows({ row: song.source })[0].marks.cue : null,
    );
  }
  return {
    tracks: songs.length,
    cues,
    jumpPositions: jumps,
    digests: Object.fromEntries(
      Array.from(digests, ([name, h]) => [name, h.digest("hex")]),
    ),
  };
}

const files = process.argv.slice(2);
try {
  const reports = files.length
    ? files.map((file) => run(read(file), false))
    : [run(fixture(), true)];
  console.log(JSON.stringify(reports, null, 2));
} catch (error) {
  if (!files.length) throw error;
  // A parser error may contain the source text or file name.
  console.error(
    "Marker comparison failed. Check the inputs and the desk build.",
  );
  process.exitCode = 1;
}
