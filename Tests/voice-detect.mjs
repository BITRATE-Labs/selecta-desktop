// How often voice activity clips words or opens for something else. Windows'
// own speech voices read a few lines to files. Nothing is recorded or played.
// Run: node Tests/voice-detect.mjs   Writes work/voice-detect.json.
import { mkdirSync, writeFileSync } from "node:fs";
import { VoiceGate } from "../src/voice-gate.ts";
import {
  at,
  fan,
  loudness,
  mix,
  music,
  quiet,
  RATE,
  rms,
  spoken,
  typing,
} from "./voice-sounds.mjs";

const voices = spoken();

/** Stretches of speech with no gap over 60 ms, as 10 ms frames. */
function words(x) {
  const level = [];
  for (let i = 0; i + 480 <= x.length; i += 480)
    level.push(20 * Math.log10(rms(x.subarray(i, i + 480)) + 1e-9));
  const top = level.reduce((a, b) => Math.max(a, b)) - 35;
  const out = [];
  let from = -1;
  let gap = 0;
  level.forEach((v, i) => {
    if (v > top) {
      if (from < 0) from = i;
      gap = 0;
    } else if (from >= 0 && ++gap > 6) {
      if (i - gap - from >= 5) out.push([from, i - gap + 1]);
      from = -1;
    }
  });
  return out;
}
function run(input) {
  const gate = new VoiceGate(RATE);
  const out = new Float32Array(480);
  const open = [];
  let loud = false;
  for (let i = 0; i + 480 <= input.length; i += 480) {
    gate.allow("voice");
    gate.process(input.subarray(i, i + 480), out);
    const r = gate.report();
    open.push(r.open);
    loud ||= r.loud;
  }
  return { open, loud };
}
const rows = [];
const alone = 60;
for (const voice of [-26, -38])
  for (const [name, make] of [
    ["quiet room", null],
    ["fan", fan],
    ["typing", typing],
    ["music", music],
  ])
    for (const below of make ? [30, 20, 12, 6] : [0]) {
      let total = 0,
        clipped = 0,
        starts = 0,
        lost = 0,
        frames = 0,
        openFrames = 0,
        openings = 0,
        loud = false;
      const noise = (sec) =>
        make ? mix(quiet(sec), at(make(sec), voice - below)) : quiet(sec);
      // First with nobody speaking, then with speech from both voices.
      const room = run(noise(alone));
      loud ||= room.loud;
      room.open.forEach((o, i) => {
        openFrames += o;
        if (o && !room.open[i - 1]) openings++;
      });
      for (const said of voices) {
        const lead = 5 * RATE;
        const input = mix(
          noise(5 + said.length / RATE + 1),
          at(said, voice, loudness(said)),
          lead,
        );
        const { open, loud: gaveUp } = run(input);
        loud ||= gaveUp;
        for (const [a, b] of words(said)) {
          total++;
          const heard = (i) => open[i + lead / 480 + 4];
          let miss = 0;
          let start = 0;
          for (let i = a; i < b; i++) {
            frames++;
            if (heard(i)) continue;
            miss++;
            if (i < a + 10) start++;
          }
          lost += miss;
          if (miss > 3) clipped++;
          if (start > 3) starts++;
        }
      }
      rows.push({
        voice,
        room: make ? `${name}, ${below} dB below the voice` : name,
        words: total,
        "clipped > 30 ms": clipped,
        "start clipped": starts,
        "speech lost %": +((100 * lost) / frames).toFixed(1),
        "opened wrongly %": +((100 * openFrames) / room.open.length).toFixed(1),
        "false openings a minute": openings / (alone / 60),
        "gave up": loud,
      });
    }
console.table(rows);
mkdirSync("work", { recursive: true });
writeFileSync("work/voice-detect.json", JSON.stringify(rows, null, 1));
