import assert from "node:assert/strict";
import { startLines } from "./start-lines.mjs";

// A 174 BPM beat is fractional at 48 kHz. At bar 38, the newer deck's
// rounded five-beat cue is one sample ahead of the playing master.
const sample = (beats) => Math.round((beats * 48000 * 60) / 174);
function pilot() {
  const playing = new Map();
  return [0, 2, 18, 20, 36, 38].map((bar, i) => {
    const side = i % 4;
    const at = sample(bar * 4);
    if (i === 4) {
      playing.delete(0);
      playing.delete(1);
    }
    playing.set(side, { at, cue: i === 4 ? sample(5) : 0 });
    const decks = [0, 1, 2, 3].map((n) => {
      const track = playing.get(n);
      if (!track) return { playing: false };
      return {
        marks: { bpm: 174, cue: track.cue, grid: 0 },
        playing: true,
        starts: 1,
        pos: track.cue + at - track.at,
      };
    });
    return {
      at,
      change: { op: "play", side, next_beat: i !== 0 },
      board: { decks, tempo_master: i < 4 ? 0 : 2 },
    };
  });
}
const check = (events) => startLines(events, false, "beat");
const pass = check(pilot());
assert.equal(pass.queued, 5);
assert.equal(pass.worstAnchorFrames, 0);
assert.equal(pass.checks.at(-1).anchor, 3);
assert.equal(pass.checks.at(-1).otherGrids[0], 1);
const wrong = pilot();
wrong.at(-1).board.tempo_master = 0;
assert.throws(() => check(wrong), /Wrong tempo master at bar 38/);
const missed = pilot();
const event = missed.at(-1);
// A sample early makes the lower numbered deck look perfectly aligned.
event.at--;
for (const side of [0, 2, 3]) event.board.decks[side].pos--;
assert.throws(() => check(missed), /missed the playing deck's beat at bar 38/);
const frozen = pilot();
frozen.at(-1).board.decks[2].pos = sample(72);
assert.throws(() => check(frozen), /Master position at bar 38/);
console.log("PASS rotated master, one-frame miss and frozen playhead");
