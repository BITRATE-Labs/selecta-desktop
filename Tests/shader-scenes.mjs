// The Director brings a scene on at any moment. Whatever the music is doing
// then, and wherever it goes from there, a scene's numbers stay numbers: one
// NaN and its picture is black for good.
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { passed } from "../src/shader/glsl.ts";

const folder = new URL("../src/shader/scenes/", import.meta.url);
const spb = 60 / 174;
/** 64 bars: music, a breakdown from beat 64 with a build, a drop at 128. */
function signal(beat) {
  const calm = beat >= 64 && beat < 128 ? 1 : 0,
    left = 128 - beat,
    hits = Math.max(0, Math.floor(beat / 2));
  return {
    ...Object.fromEntries(passed.map((name) => [name, 0.4])),
    ...{ time: beat * spb, beat, phase: beat % 1, bar: (beat % 4) / 4 },
    ...{ phrase: (beat % 64) / 64, phraseIndex: Math.floor(beat / 64) },
    ...{
      calm,
      quiet: calm > 0,
      build: calm && left < 32 ? 1 - left / 32 : 0,
      on: 1,
      deck: 0,
    },
    due: left > 0 && left <= 8 ? left : 99,
    ...{ drops: beat < 128 ? 0 : 1, drop: beat < 128 || beat > 144 ? 0 : 1 },
    dropAge: beat < 128 ? beat + 20 : beat - 128,
    ...{ kicks: hits, snares: hits, hats: hits * 4 },
    ...{ kickAge: 0.1, snareAge: 0.2 },
  };
}
let count = 0;
for (const file of readdirSync(folder)) {
  const { default: scene } = await import(new URL(file, folder));
  count++;
  if (!scene.each) continue;
  for (const own of [false, true])
    for (let from = 0; from < 256; from += 3) {
      const mem = {};
      for (let i = 0; i < 90; i++) {
        const beat = from + i * 0.25;
        const given = scene.each({ signal: signal(beat), own }, mem);
        assert.ok(given.length <= 16, file);
        assert.ok(
          given.every(Number.isFinite),
          `${file} on at beat ${from}, at ${beat}: ${given}`,
        );
      }
    }
}
console.log(count + " scenes: numbers stay numbers, whenever they come on");
