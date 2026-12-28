import assert from "node:assert/strict";
import test from "node:test";
import { withMemoryBeats } from "../src/memory-beats.ts";
import { cues, markers } from "../src/markers.ts";
import {
  inverse,
  memoryEdit,
  moveMarker,
  original,
} from "../src/marker-edits.ts";
import { markerSpots } from "../src/marker-spots.ts";
import { cueSnapshot } from "../src/room-cues.ts";
import { landmarks } from "../src/smart-snap.ts";
import { waveNotes, wavePoints } from "../src/wave-markers.ts";

const hz = 48000,
  length = hz * 180;
const grid = { bpm: 174, grid: 0 };
const frame = (n) => Math.round((n * 60 * hz) / grid.bpm);
const phrase = (at) => ({ at, kind: "drop", origin: "detected" });
const cue = (key, at) => ({ key, at, name: key, slot: null, kind: "cue" });
function track(imports, rows = [phrase(frame(96))]) {
  return {
    onGrid: true,
    phrases: rows,
    mine: { pinned: ["grid"], hidden: [], cues: [] },
    source: { cues: imports },
  };
}
const load = (song) => withMemoryBeats(song, grid, length, hz);

test("offset imports use one position for the list, both wave layers and room, preserving source frames", () => {
  const beats = [frame(96), frame(160)];
  const raw = [beats[0] + 46 * 48, beats[1] - 46 * 48];
  const song = track(
    raw.map((at, i) => cue(String(i), at)),
    beats.map(phrase),
  );
  const before = structuredClone(song);
  const deck = load(song);
  const positions = (points) => points.map((c) => c.at);
  assert.deepEqual(positions(cues(deck)), beats);
  assert.deepEqual(positions(wavePoints(deck.mine, deck.source)), beats);
  assert.deepEqual(
    positions(waveNotes(deck, 900, 120, length, false, () => 10)),
    beats,
  );
  assert.deepEqual(
    cueSnapshot(deck).saved,
    beats.map((at) => [at, null, null]),
  );
  const d = { marks: { ...grid, cue: raw[0] }, length };
  assert.deepEqual(positions(landmarks(d, deck, false)), beats);
  const pinned = { ...deck, mine: { ...deck.mine, pinned: ["grid", "cue"] } };
  assert.deepEqual(positions(landmarks(d, pinned, false)), [
    beats[0],
    raw[0],
    beats[1],
  ]);
  const all = markers(deck);
  for (const filter of ["All", "Cues", "Phrases"]) {
    const spots = markerSpots(all, deck.phrases, [], filter, String);
    assert.deepEqual(positions(spots), beats);
    if (filter === "All")
      assert.ok(
        spots.every(
          (spot) => spot.cues.length === 1 && spot.phrases.length === 1,
        ),
      );
  }
  assert.deepEqual(
    all.map((m) => m.sourceAt),
    raw,
  );
  assert.deepEqual(
    all.map((m) => original(deck, m)[0].was.at),
    raw,
  );
  assert.deepEqual(positions(deck.source.cues), raw);
  assert.deepEqual(song, before);
  assert.deepEqual(positions(cues(song)), raw);
  const preview = withMemoryBeats(
    deck,
    { ...grid, grid: 9000 },
    length,
    hz,
    song.phrases,
  );
  assert.deepEqual(positions(cues(preview)), raw);
  assert.deepEqual(positions(cues(deck)), beats);
});

test("only a chosen grid and an isolated in-range memory near a phrase qualify", () => {
  const at = frame(96);
  const memory = cue("m", at + 2400);
  const song = track([memory]);
  assert.equal(cues(load(song))[0].at, at);
  for (const skipped of [
    { ...song, onGrid: false },
    { ...song, mine: { ...song.mine, pinned: [] } },
    { ...song, roomGrid: "manual" },
    { ...song, remote: true },
    { ...song, mine: { ...song.mine, hidden: ["m"] } },
    { ...song, mine: { ...song.mine, cues: [cue("local", at)] } },
    { ...song, mine: { ...song.mine, cues: [cue("m", frame(12))] } },
    track([cue("far", at + 2401)]),
    track([{ ...memory, slot: 2 }]),
    track([{ ...memory, kind: "load" }]),
    track([{ ...memory, slot: 3, memory: true }]),
    track([{ ...memory, end: frame(112) }]),
    track([memory, { ...memory, key: "hot", slot: 4 }]),
    track([memory, cue("second", at - 500)]),
    track([memory], [phrase(at + 2000)]),
    track([memory], [{ ...phrase(at), bass_at: memory.at }]),
    track([memory], [phrase(at), phrase(at + 1)]),
    track([memory], []),
  ])
    assert.equal(load(skipped), skipped);
  const fast = track([cue("fast", hz + 1500)], [phrase(hz)]);
  assert.equal(withMemoryBeats(fast, { grid: 0, bpm: 360 }, length, hz), fast);
  assert.equal(withMemoryBeats(song, grid, at + 1, hz), song);
});

test("remove, restore and keep original all edit the exact imported frame", () => {
  const raw = frame(96) + 48 * 46;
  const song = track([cue("memory", raw)]);
  song.notes = { on: { memory: { text: "Build", hover: true } } };
  const deck = load(song);
  const [marker] = markers(deck);
  const remove = memoryEdit(deck, marker);
  const [put] = remove;
  assert.equal(put.was.at, raw);
  assert.deepEqual(put.now, { ...put.was, hidden: true });
  assert.equal(put.now.note, "Build");
  const hidden = load({ ...song, mine: { ...song.mine, hidden: ["memory"] } });
  assert.deepEqual(cues(hidden), []);
  const [off] = markers(hidden);
  assert.equal(off.at, raw);
  assert.deepEqual(memoryEdit(hidden, off), inverse(remove));
  const [copy, hide] = moveMarker(deck, marker, marker.sourceAt);
  assert.equal(copy.now.at, raw);
  assert.equal(copy.now.note, "Build");
  assert.deepEqual(hide, put);
});

test("the memory action preserves pads, loops and attached notes", () => {
  const hot = { ...cue("hot", 1200), slot: 4 };
  const memory = cue("m", 1200);
  const pair = track([hot, memory]);
  const [joined] = markers(pair);
  assert.equal(joined.with, "m");
  const [remove] = memoryEdit(pair, joined);
  assert.deepEqual([remove.key, remove.now.hidden], ["m", true]);
  const local = track([]);
  local.mine.cues = [
    memory,
    { ...hot, memory: true },
    { ...cue("loop", 4000), end: 5000 },
  ];
  const [plain, dual, loop] = markers(local);
  assert.equal(memoryEdit(local, plain)[0].now, null);
  const [{ now }] = memoryEdit(local, dual);
  assert.deepEqual([now.pad, now.memory], [4, false]);
  assert.equal(memoryEdit(local, loop), undefined);
  local.notes = { on: { m: { text: "Mix out" } } };
  const [note] = markers(local);
  const keep = memoryEdit(local, note)[0].now;
  assert.deepEqual(
    [keep.memory, keep.pad, keep.note],
    [false, null, "Mix out"],
  );
});
