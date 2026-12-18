// Generated test music for the browser checks: real-length tracks with a
// kick on every beat, offbeat hats, a bass line and a chord in a known key,
// in WAV, FLAC and MP3 with known title, artist, BPM and key tags. No
// recorded music is used. FLAC and MP3 need ffmpeg on PATH.
//
//   node web/make-music.mjs <dir> [tracks=30]
//
// Writes the files and <dir>/music.json (what each file's tags say). WAVs
// carry no BPM or key, so the browser has to measure their tempo; some have
// no tags at all, only "Artist - Title" in the file name.
import { spawnSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const dir = process.argv[2];
const count = Number(process.argv[3] ?? 30);
if (!dir) throw Error("node web/make-music.mjs <dir> [tracks]");
mkdirSync(dir, { recursive: true });

const KEYS = [
  ["Am", 57, "minor"],
  ["C", 48, "major"],
  ["Fm", 53, "minor"],
  ["G", 55, "major"],
  ["Dm", 50, "minor"],
  ["E", 52, "major"],
  ["Gm", 55, "minor"],
  ["B♭", 46, "major"],
];
const hz = (midi) => 440 * 2 ** ((midi - 69) / 12);
// A small deterministic noise source for the hats.
let seed = 1;
const noise = () =>
  ((seed = (seed * 1103515245 + 12345) >>> 0) / 2 ** 32) * 2 - 1;

function synth(rate, seconds, bpm, root, mode) {
  const n = Math.round(rate * seconds);
  const pcm = new Int16Array(n * 2);
  const beat = (60 / bpm) * rate;
  const third = mode === "minor" ? 3 : 4;
  const chord = [root + 12, root + 12 + third, root + 19].map(hz);
  const bass = [0, 0, 5, 7].map((s) => hz(root - 12 + s));
  for (let i = 0; i < n; i++) {
    const b = i / beat;
    const t = (i % beat) / rate; // seconds since the beat
    const bar = Math.floor(b / 4);
    // Kick: a falling sine, every beat.
    const kick =
      Math.sin(2 * Math.PI * (45 * t + (380 * (1 - Math.exp(-t * 25))) / 25)) *
      Math.exp(-t * 9);
    // Hat on the offbeat.
    const off = (((b + 0.5) % 1) * beat) / rate;
    const hat = noise() * Math.exp(-off * 60) * 0.25;
    const f = bass[bar % 4];
    const low =
      Math.sin((2 * Math.PI * f * i) / rate) * 0.3 * (1 - Math.exp(-t * 40));
    let pad = 0;
    for (const c of chord) pad += Math.sin((2 * Math.PI * c * i) / rate) * 0.06;
    const l = 0.55 * kick + hat * 0.8 + low + pad;
    const r = 0.55 * kick + hat * 1.2 + low + pad * 0.9;
    pcm[2 * i] = Math.max(-1, Math.min(1, l * 0.8)) * 32767;
    pcm[2 * i + 1] = Math.max(-1, Math.min(1, r * 0.8)) * 32767;
  }
  return pcm;
}
function wav(path, rate, pcm) {
  const h = Buffer.alloc(44);
  h.write("RIFF", 0);
  h.writeUInt32LE(36 + pcm.byteLength, 4);
  h.write("WAVEfmt ", 8);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(2, 22);
  h.writeUInt32LE(rate, 24);
  h.writeUInt32LE(rate * 4, 28);
  h.writeUInt16LE(4, 32);
  h.writeUInt16LE(16, 34);
  h.write("data", 36);
  h.writeUInt32LE(pcm.byteLength, 40);
  writeFileSync(path, Buffer.concat([h, Buffer.from(pcm.buffer)]));
}
function ffmpeg(args) {
  const r = spawnSync("ffmpeg", [
    "-hide_banner",
    "-loglevel",
    "error",
    "-y",
    ...args,
  ]);
  if (r.status !== 0) throw Error("ffmpeg failed: " + r.stderr);
}

const list = [];
// One long FLAC first: seven minutes, for loading while a deck plays.
const plan = [{ format: "flac", seconds: 420, long: true }];
for (let i = 0; i < count; i++)
  plan.push({
    format: ["wav", "flac", "mp3"][i % 3],
    seconds: 210 + ((i * 37) % 150),
  });
for (const [i, p] of plan.entries()) {
  const [key, root, mode] = KEYS[i % KEYS.length];
  const bpm = p.long ? 126 : 118 + ((i * 7) % 30);
  const rate = i % 2 ? 44100 : 48000;
  const artist = "Selecta Test " + "ABCDEFGH"[i % 8];
  const title =
    (p.long ? "Long Night " : "Study ") + String(i).padStart(2, "0");
  const name = `${artist} - ${title}.${p.format}`;
  const path = join(dir, name);
  const tagged = p.format !== "wav" || i % 9 !== 1;
  const pcm = synth(rate, p.seconds, bpm, root, mode);
  if (p.format === "wav" && !tagged) wav(path, rate, pcm);
  else {
    const raw = join(dir, `raw-${i}.wav`);
    wav(raw, rate, pcm);
    const meta = ["title=" + title, "artist=" + artist];
    if (p.format === "mp3") meta.push("TBPM=" + bpm, "TKEY=" + key);
    else if (p.format === "flac") meta.push("BPM=" + bpm, "INITIALKEY=" + key);
    const codec =
      p.format === "mp3"
        ? ["-c:a", "libmp3lame", "-b:a", "256k", "-id3v2_version", "3"]
        : p.format === "flac"
          ? ["-c:a", "flac"]
          : ["-c:a", "pcm_s16le"];
    ffmpeg([
      "-i",
      raw,
      ...meta.flatMap((m) => ["-metadata", m]),
      ...codec,
      path,
    ]);
    rmSync(raw);
  }
  list.push({
    name,
    format: p.format,
    seconds: p.seconds,
    rate,
    title,
    artist,
    bpm,
    key: p.format === "wav" ? "" : key,
    tagged: p.format !== "wav",
  });
  console.log(name);
}
writeFileSync(join(dir, "music.json"), JSON.stringify(list, null, 2));
