// Listen renders the same two bars through the mixer. Check the shipped PCM
// independently, including the exact dry reference and half-beat timing.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

function pcm(filename) {
  const file = fs.readFileSync(filename);
  assert.equal(file.toString("ascii", 0, 4), "RIFF");
  assert.equal(file.readUInt32LE(4), file.length - 8);
  assert.equal(file.toString("ascii", 8, 16), "WAVEfmt ");
  assert.equal(file.readUInt16LE(20), 1);
  assert.equal(file.readUInt16LE(22), 2);
  assert.equal(file.readUInt32LE(24), 48000);
  assert.equal(file.readUInt16LE(34), 16);
  assert.equal(file.toString("ascii", 36, 40), "data");
  assert.equal(file.readUInt32LE(40), file.length - 44);
  return file.subarray(44);
}

export function checkReels(crate, folder) {
  const json = (dir, name) =>
    JSON.parse(fs.readFileSync(path.join(dir, name), "utf8"));
  const source = json(crate, "crate.json").find(
    (e) => e.title === "Glass Orchard",
  );
  assert.equal(source.marks.bpm, 174);
  const phrase = Math.round((8 * 48000 * 60) / 174);
  const input = pcm(path.join(crate, source.path)).subarray(
    4 * source.marks.drop,
    4 * (source.marks.drop + phrase),
  );
  assert.equal(input.length, 4 * phrase);
  const sound = (name) => pcm(path.join(folder, name + ".wav"));
  const beat = sound("BeatFX");
  const color = sound("Color");
  const names = [
    "Dry",
    "Low Cut Echo",
    "Echo",
    "MT Delay",
    "Spiral",
    "Reverb",
    "Trans",
    "Enigma Jet",
    "Flanger",
    "Phaser",
    "Stretch",
    "Slip Roll",
    "Roll",
    "Mobius Saw",
    "Mobius Tri",
  ];
  const pieces = json(folder, "BeatFX.json");
  assert.deepEqual(
    pieces.map((p) => p.name),
    names,
  );
  const passes = json(folder, "levels.json");
  const hashes = new Set();
  let loudest = 0;
  for (const [wav, info, total] of [
    [color, passes, 13],
    [beat, pieces, 15],
  ]) {
    assert.equal(info.length, total);
    assert.equal(wav.length, total * input.length);
    for (const [i, p] of info.entries()) {
      assert.equal(p.start, phrase * i);
      assert.equal(p.end, phrase * (i + 1));
      if (wav === beat) assert.equal(p.position, i);
      const clip = wav.subarray(p.start * 4, p.end * 4);
      const hash = createHash("sha256").update(clip).digest("hex");
      assert.equal(
        hashes.has(hash),
        i === 0 && wav === beat,
        "Only the dry opening should repeat",
      );
      hashes.add(hash);
      let peak = 0,
        energy = 0;
      for (let j = 0; j < clip.length; j += 2) {
        const sample = clip.readInt16LE(j) / 32767;
        peak = Math.max(peak, Math.abs(sample));
        energy += sample * sample;
      }
      assert(peak > 0.01 && peak < 1);
      loudest = Math.max(loudest, peak);
      assert(
        peak <= p.peak + 0.00002 &&
          Math.abs(Math.sqrt(energy / (2 * phrase)) - p.rms) < 0.002,
        "measured levels, allowing for edge fades",
      );
    }
  }
  for (const [i, label] of [
    "Filter",
    "Space",
    "DubEcho",
    "Crush",
    "Pitch",
    "Noise",
  ].entries()) {
    const one = sound(label);
    assert.equal(one.length, 3 * input.length);
    assert(
      one.subarray(0, input.length).equals(color.subarray(0, input.length)),
    );
    assert(
      one
        .subarray(input.length)
        .equals(
          color.subarray(
            input.length * (1 + 2 * i),
            input.length * (3 + 2 * i),
          ),
        ),
    );
  }

  const half = (48000 * 30) / 174;
  // Derive selected effects directly from the original file. Compare the
  // delay taps, gated portions and the edge fades channel by channel.
  const errors = { Dry: 0, Echo: 0, Trans: 0 };
  for (let i = 0; i < phrase; i++) {
    const fade = Math.min(1, i / 160, (phrase - i - 1) / 160);
    const pos = i % half;
    const gate = Math.max(0, Math.min(1, pos / 128, (half / 2 - pos) / 128));
    for (let ch = 0; ch < 2; ch++) {
      const read = (n) => input.readInt16LE(4 * n + 2 * ch) / 32768;
      const tap = (lag) => {
        const a = i - Math.floor(lag);
        if (a <= 0) return a === 0 ? read(0) : 0;
        return read(a) + (read(a - 1) - read(a)) * (lag % 1);
      };
      const dry = read(i);
      const echo =
        0.775 * dry +
        0.45 * tap(half) +
        0.255 * tap(2 * half) +
        0.135 * tap(3 * half) +
        0.06 * tap(4 * half);
      const trans = dry * (0.25 + 0.75 * gate);
      const delta = (id, signal) =>
        Math.abs(
          beat.readInt16LE((id * phrase + i) * 4 + 2 * ch) -
            signal * 0.74 * fade * 32767,
        );
      errors.Dry = Math.max(errors.Dry, delta(0, dry));
      errors.Echo = Math.max(errors.Echo, delta(2, echo));
      errors.Trans = Math.max(errors.Trans, delta(6, trans));
    }
  }
  for (const [label, worst] of Object.entries(errors))
    assert(worst <= 1, label + " deviated by " + worst + " PCM counts");
  return {
    framesPerPosition: phrase,
    beatPositions: pieces.length - 1,
    colorPositions: (passes.length - 1) / 2,
    distinctSignals: hashes.size,
    loudest,
    maxErrorPcm16: errors,
  };
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url)
  console.log(
    JSON.stringify(checkReels(process.argv[2], process.argv[3]), null, 2),
  );
