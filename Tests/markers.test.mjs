import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { decorate, hotCue } from "../src/music.ts";
import { nativeRows } from "../src/catalog-rows.ts";
import { cueSnapshot, withRoomCues } from "../src/room-cues.ts";
import { landmarks } from "../src/smart-snap.ts";
import { wavePoints } from "../src/wave-markers.ts";
import {
  cues,
  markers,
  onPad,
  ownFirst,
  label,
  look,
  memoryCues,
  stopNames,
} from "../src/markers.ts";

const cases = JSON.parse(
  readFileSync(new URL("./marker-cases.json", import.meta.url), "utf8"),
);
function track({ mine, imported, notes }) {
  return { mine, source: { cues: imported }, notes };
}
const deck = { length: 1000, marks: { cue: 0, drop: 0, bpm: 120 } };

test("loading prefers a memory cue on a pad to a later unassigned cue", () => {
  const start = (cues) =>
    nativeRows({ item: { fields: {}, cues } })[0].marks.cue;
  const first = { key: "pad", slot: 0, at: 10, name: "", kind: "cue" };
  const both = { ...first, key: "dual", slot: 2, at: 20, memory: true };
  const last = { ...first, key: "memory", slot: null, at: 30 };
  assert.equal(start([first, both, last]), 20);
  assert.equal(start([first, { ...both, kind: "loop", end: 24 }, last]), 30);
  assert.equal(start([first]), 10);
});

test("the Memory tab lists what a deck can call as a memory, in time order", () => {
  const cue = (key, at, more) => ({ key, at, slot: null, name: "", ...more });
  const song = track({
    mine: {
      hidden: ["hidden"],
      cues: [cue("own", 30), cue("both", 10, { slot: 2, memory: true })],
    },
    imported: [
      cue("late", 50),
      cue("loop", 20, { end: 24, kind: "loop" }),
      cue("hidden", 25),
      cue("pad", 15, { slot: 1 }),
      cue("outside", 1000),
    ],
  });
  const keys = memoryCues(song, 1000).map((c) => c.key);
  assert.deepEqual(keys, ["both", "loop", "own", "late"]);
  assert.deepEqual(memoryCues(undefined, 1000), []);
});

test("a local key wins even if the import had a different pad", () => {
  const song = track(cases[0]);
  assert.equal(hotCue(song, 5), undefined);
  assert.deepEqual(
    wavePoints(song.mine, song.source).map((p) => p.at),
    [20, 50, 60],
  );
});

test("only times, pads and loop ends reach the room, including both uses of a cue", () => {
  const song = track(cases[0]);
  song.notes = { track: "private", on: { local: { text: "private" } } };
  const points = cueSnapshot(song);
  assert.deepEqual(points, {
    saved: [
      [20, 0, null],
      [20, null, null],
      [50, null, null],
    ],
  });
  const remote = withRoomCues(song, points);
  assert.deepEqual(cueSnapshot(remote), points);
  assert.equal(remote.notes, undefined);
  assert.equal(hotCue(remote, 0)?.at, 20);
  assert.equal(hotCue(remote, 15), undefined);
});

test("a memory cue on a pad counts for memory-only alignment", () => {
  const song = track(cases[0]);
  assert.deepEqual(
    landmarks(deck, song, false).map((p) => p.at),
    [0, 20, 50],
  );
  assert.deepEqual(
    landmarks(deck, song, true).map((p) => p.at),
    [0, 20, 50, 60],
  );
});

test("places, names and private notes never create playback cues", () => {
  const song = track(cases[2]);
  const { songs } = decorate({
    songs: [{ id: "track" }],
    catalog: { local: {}, notes: { track: song.notes } },
  });
  assert.equal(songs[0].notes, song.notes);
  assert.deepEqual(cueSnapshot(song).saved, []);
  assert.deepEqual(wavePoints(song.mine, song.source), []);
  for (const auto of [true, false])
    assert.deepEqual(landmarks(deck, song, auto), landmarks(deck, {}, auto));
});

test("the window reads the same cues and pads as the desk", () => {
  for (const row of cases) {
    const song = track(row);
    const before = structuredClone(song);
    const list = cues(song);
    assert.equal(cues(song), list);
    assert.deepEqual(
      list.map((m) => m.key),
      row.visible,
      row.name,
    );
    for (let i = 0; i < 16; i++) {
      assert.equal(onPad(song, i)?.key, row.pads[i], row.name);
      assert.equal(hotCue(song, i)?.key, row.pads[i], row.name);
    }
    assert.deepEqual(song, before);
  }
});

test("the display keeps hidden and covered cues without reordering playback", () => {
  const song = track(cases[0]);
  assert.deepEqual(
    ownFirst(song).map((m) => m.key),
    ["local", "copied", "visible"],
  );
  assert.deepEqual(
    markers(song).map((m) => [m.key, m.off]),
    [
      ["covered", "covered"],
      ["hidden", "hidden"],
      ["local", undefined],
      ["copied", "covered"],
      ["copied", undefined],
      ["visible", undefined],
    ],
  );
  assert.deepEqual(
    cues(song).map((m) => m.key),
    cases[0].visible,
  );
});

test("only the editor pairs the imported pad with a memory cue on the same frame", () => {
  const song = track(cases[1]);
  const gold = { ink: "gold", icon: "star" };
  song.mine = { cues: [], styles: { memory: gold } };
  song.notes = {
    on: { first: { text: "pad" }, memory: { text: "line", hover: true } },
  };
  const before = structuredClone(song);
  const pins = markers(song);
  assert.deepEqual(
    pins.map((m) => m.key),
    ["first", "next", "pad-loop"],
  );
  assert.equal(pins[0].with, "memory");
  assert.equal(pins[0].memory, true);
  assert.equal(pins[0].hover, true);
  assert.equal(pins[0].note, "pad\nline");
  assert.equal(look(pins[0]), gold);
  // A color that came with the memory cue stays off the pad.
  const plain = look(onPad(song, 2));
  delete song.mine.styles;
  song.source.cues.find((c) => c.key === "memory").art = gold;
  assert.deepEqual(look(markers(song)[0]), plain);
  song.mine = structuredClone(before.mine);
  song.source = structuredClone(before.source);
  assert.equal(label(pins[0]), "Pad 3");
  // The loop keeps its slot color when the memory cue is paired.
  assert.deepEqual(look(pins[2]), { ink: "gold", icon: "loop" });
  assert.equal(onPad(song, 2).memory, false);
  assert.equal(cues(song).length, 4);
  assert.deepEqual(song, before);
});

test("a missing imported cue leaves its note at the last known time until it returns", () => {
  const song = track(cases[2]);
  const [place, missing] = markers(song);
  assert.equal(place.at, 30);
  assert.equal(place.note, "place text");
  assert.equal(place.hover, true);
  assert.deepEqual(look(place), { ink: "light", icon: "note" });
  assert.equal(missing.at, 60);
  assert.equal(missing.slot, null);
  assert.equal(missing.memory, false);
  assert.equal(label(missing), "Note");
  const style = { ink: "light", icon: "vocal" };
  assert.equal(
    look(markers({ ...song, mine: { styles: { absent: style } } })[1]),
    style,
  );
  const back = {
    ...song,
    source: { cues: [{ ...song.notes.on.absent.cue, at: 62 }] },
  };
  const restored = markers(back);
  assert.equal(restored.length, 2);
  assert.equal(restored[1].at, 62);
  assert.equal(restored[1].note, "import text");
  assert.equal(onPad(back, 3).at, 62);
  assert.equal(onPad(song, 3), undefined);
});

test("a room carries at most 128 stops and no unsupported pad numbers", () => {
  const song = {
    mine: {
      cues: Array.from({ length: 150 }, (_, i) => ({
        key: String(i),
        at: i,
        slot: i ? i % 8 : 15,
        memory: true,
      })),
    },
  };
  const { saved } = cueSnapshot(song);
  assert.equal(saved.length, 128);
  assert.deepEqual(saved.slice(0, 3), [
    [0, null, null],
    [1, 1, null],
    [1, null, null],
  ]);
});

test("arrow hints default to all controller stops and honor each opt-out", () => {
  const all =
    "Memory cues · Hot cues · Loops · Section starts · Phrases and bass hits · Notes";
  assert.equal(stopNames({}), all);
  assert.equal(
    stopNames({ stop_memory: false }),
    all.slice("Memory cues · ".length),
  );
  const off = {
    stop_memory: false,
    stop_hot: false,
    stop_loops: false,
    stop_sections: false,
    stop_phrases: false,
    stop_notes: false,
  };
  assert.equal(stopNames(off), "");
  for (const [name, text] of Object.entries({
    memory: "Memory cues",
    hot: "Hot cues",
    loops: "Loops",
    sections: "Section starts",
    phrases: "Phrases and bass hits",
    notes: "Notes",
  }))
    assert.equal(stopNames({ ...off, ["stop_" + name]: true }), text);
});
