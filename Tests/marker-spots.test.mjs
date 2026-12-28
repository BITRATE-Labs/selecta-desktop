import assert from "node:assert/strict";
import test from "node:test";
import { markerSpots } from "../src/marker-spots.ts";
import { phraseBar } from "../src/phrase-symbol.ts";

const cue = { at: 48002, key: "memory", memory: true, imported: true };
const phrase = { at: 48000, kind: "drop", bass_at: 72000 };
const pad = { index: 1, cut: { start: 48001, end: 50000 } };
const display = (t) => String(Math.round(t / 48));

test("one displayed time preserves the independent cue, phrase and sampler frames", () => {
  const all = markerSpots([cue], [phrase], [pad], "All", display);
  assert.equal(all.length, 2);
  assert.equal(all[0].at, 48000);
  assert.equal(all[0].cues[0].at, 48002);
  assert.equal(all[0].pads[0].cut.start, 48001);
  assert.equal(all[0].phrases[0].phrase, phrase);
  assert.equal(all[1].phrases[0].bass, true);
  assert.equal(
    markerSpots([cue], [phrase], [pad], "Cues", display)[0].at,
    48002,
  );
  assert.equal(markerSpots([cue], [phrase], [pad], "Notes", display).length, 0);
  assert.equal(
    markerSpots([cue], [phrase], [pad], "Phrases", display)[0].cues.length,
    0,
  );
  assert.equal(
    markerSpots([{ ...cue, at: 48024 }], [phrase], [], "All", display).length,
    3,
  );
});

test("brackets face in, phrase and rest bars have no arms, and track edges stay visible", () => {
  for (const overview of [false, true]) {
    const begin = phraseBar("start", 0, 400, overview),
      end = phraseBar("end", 400, 400, overview);
    assert.equal(begin.left, 0);
    assert.equal(end.left + end.thickness, 400);
    assert.ok(begin.arm > 0);
    assert.equal(end.arm, -begin.arm);
    for (const phase of ["inside", "rest"]) {
      assert.deepEqual(phraseBar(phase, 194.38, 400, overview), {
        left: 194,
        thickness: 1,
        arm: 0,
      });
    }
  }
});
