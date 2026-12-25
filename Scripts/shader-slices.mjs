// Cuts a short piece of a recorded take for the shader lab: the audio, what
// the Stage page would have received, and where the drums really are.
//   node Scripts/shader-slices.mjs <take folder> <name> <start s> [length s]
// Reads the take only. Everything lands in work/slices/<name>, never in git.
import { execFileSync } from "node:child_process";
import { createReadStream, existsSync, mkdirSync, openSync } from "node:fs";
import { readFileSync, readSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import path from "node:path";

const [take, name, from, length = "18"] = process.argv.slice(2);
if (!(Number(from) >= 0) || !/^[a-z0-9-]+$/.test(name ?? ""))
  throw Error("shader-slices.mjs <take folder> <name> <start s> [length s]");
const root = path.join(import.meta.dirname, "..");
const out = path.join(root, "work/slices", name);
mkdirSync(out, { recursive: true });
const rate = 48000;
const start = Number(from) * rate,
  frames = Number(length) * rate;
// Twenty-five seconds of run-up settle the levels, as they would live.
const lead = Math.min(start, 25 * rate);

const wav = path.join(out, "lead.wav");
const cut = (at, n, file) =>
  execFileSync("ffmpeg", [
    ...["-loglevel", "error", "-y", "-ss", String(at / rate)],
    ...["-t", String(n / rate), "-i", path.join(take, "master.wav")],
    ...["-c", "copy", file],
  ]);
cut(start, frames, path.join(out, "audio.wav"));
cut(start - lead, frames + lead, wav);
const target = process.env.CARGO_TARGET_DIR || path.join(root, "target");
const tool = path.join(target, "release/examples/stage-sound.exe");
if (!existsSync(tool))
  throw Error(
    "First: cargo build --release -p selecta-engine --example stage-sound",
  );
const sounds = execFileSync(tool, [wav], { maxBuffer: 1 << 30 })
  .toString()
  .trim()
  .split("\n")
  .map((line) => JSON.parse(line));

// The boards around the slice. Rows are about 60 ms apart.
const rows = [];
for await (const line of createInterface({
  input: createReadStream(path.join(take, "display.jsonl")),
})) {
  const at = Number(/^\{"at":(\d+)/.exec(line)?.[1]);
  if (at < start - lead - rate) continue;
  // Positions belong to the audio block they were sampled from.
  const row = JSON.parse(line);
  row.at = row.sampled;
  rows.push(row);
  if (at > start + frames + rate) break;
}
const channels = ["a", "b", "c", "d"];
let cursor = 0;
function boardAt(at) {
  while (cursor > 0 && rows[cursor].at > at) cursor--;
  while (cursor + 1 < rows.length && rows[cursor + 1].at <= at) cursor++;
  const row = rows[cursor],
    next = rows[cursor + 1] ?? row;
  return row.board.decks.slice(0, 4).map((d, i) => {
    const after = next.board.decks[i];
    const span = next.at - row.at;
    // Between rows the deck moves at the speed those rows show.
    const moved = after.id === d.id ? after.pos - d.pos : 0;
    const speed =
      d.playing && span && moved > 0 && moved < span * 1.5 ? moved / span : 0;
    return {
      d,
      pos: d.pos + speed * (at - row.at),
      level: row.levels[channels[i]] ?? 0,
      row,
    };
  });
}
const overviews = JSON.parse(
  readFileSync(path.join(take, "overviews.json"), "utf8"),
);
const bins = {};
const short = (id) => (/^0+$/.test(id) ? "" : id.slice(0, 8));
const packets = sounds.map(({ at, spectrum, sound }) => {
  const decks = boardAt(at + start - lead);
  return {
    // Milliseconds from the first frame of the clip; the run-up is negative.
    t: ((at - lead) / rate) * 1000,
    spectrum,
    sound,
    master: decks[0].row.levels.master,
    cross: decks[0].row.board.cross,
    decks: decks.map(({ d, pos, level }) => {
      const id = short(d.id);
      if (id && level > 0.001 && overviews[d.id])
        bins[id] ??= Buffer.from(overviews[d.id].flat()).toString("base64");
      const bpm = d.marks.bpm;
      return {
        ...{ id, rev: d.rev, length: d.length, pos, playing: d.playing },
        ...{ level, bpm, beat: bpm > 0 ? (rate * 60) / bpm : 0 },
        ...{ grid: d.marks.grid, cue: d.marks.cue, drop: d.marks.drop },
        barOffset: d.marks.bar_offset ?? 0,
        phraseOffset: d.marks.phrase_offset ?? 0,
        ...{ loop_in: d.loop_in, loop_out: d.loop_out },
      };
    }),
  };
});

// Truth: Selecta's own drum stem for the same moments, where it exists. The
// page never sees this. It is what the kick detector is marked against.
const CHUNK = rate * 6,
  EDGE = rate / 10;
const stems = path.join(take, "../../Stems-v1");
const regions = new Map();
const missing = new Set();
function drums(id, pos) {
  const page = Math.floor(pos / CHUNK);
  const key = id + "/" + String(page).padStart(4, "0");
  if (!regions.has(key)) {
    const file = path.join(stems, key + ".four");
    if (existsSync(file)) {
      const raw = Buffer.alloc((CHUNK + 2 * EDGE) * 12 + 32);
      readSync(openSync(file, "r"), raw);
      regions.set(key, raw);
    } else {
      regions.set(key, null);
      missing.add(key);
    }
  }
  const raw = regions.get(key);
  if (!raw) return 0;
  const at = 32 + (Math.floor(pos) - page * CHUNK + EDGE) * 12;
  return (raw.readInt16LE(at) + raw.readInt16LE(at + 2)) / 32768;
}
const drum = new Float32Array(frames);
let covered = 0;
for (let n = 0; n < frames; n += 480) {
  const decks = boardAt(start + n).filter(
    ({ d, level }) => d.playing && level > 0.02,
  );
  let known = decks.length > 0;
  for (let k = 0; k < 480; k++)
    for (const { d, pos } of decks) {
      const p = pos + k;
      if (p < 0 || p >= d.length) continue;
      drum[n + k] += drums(d.id, p) * d.fader * d.trim * d.low;
      if (!k)
        known &&= !!regions.get(
          d.id + "/" + String(Math.floor(p / CHUNK)).padStart(4, "0"),
        );
    }
  covered += known ? 480 : 0;
}
function band(x, lo, hi) {
  // Two band-pass biquads, then the peak level of each 2 ms.
  const w = (2 * Math.PI * Math.sqrt(lo * hi)) / rate,
    q = Math.sqrt(lo * hi) / (hi - lo),
    alpha = Math.sin(w) / (2 * q),
    a0 = 1 + alpha;
  let y = x;
  for (let pass = 0; pass < 2; pass++) {
    const z = new Float32Array(y.length);
    let x1 = 0,
      x2 = 0,
      y1 = 0,
      y2 = 0;
    for (let i = 0; i < y.length; i++) {
      const v =
        (alpha * (y[i] - x2) + 2 * Math.cos(w) * y1 - (1 - alpha) * y2) / a0;
      x2 = x1;
      x1 = y[i];
      y2 = y1;
      z[i] = y1 = v;
    }
    y = z;
  }
  const env = new Float32Array(Math.floor(y.length / 96));
  for (let i = 0; i < env.length; i++) {
    // Look half a low cycle either side, so the envelope has no ripple.
    for (
      let j = Math.max(0, i * 96 - 240);
      j < i * 96 + 336 && j < y.length;
      j++
    )
      env[i] = Math.max(env[i], Math.abs(y[j]));
  }
  return env;
}
const low = band(drum, 45, 100),
  body = band(drum, 160, 280),
  noise = band(drum, 2500, 8000);
const top = (x) =>
  Float32Array.from(x).sort()[Math.floor(x.length * 0.97)] || 1;
const onsets = (x, y) => {
  const peak = top(x),
    found = [];
  for (let i = 12; i < x.length - 12; i++) {
    const rise = Math.max(...x.subarray(i, i + 8)) - x[i - 8];
    if (rise < 0.4 * peak) continue;
    if (found.length && i - found.at(-1) < 50) continue;
    if (y(i)) found.push(i);
  }
  // The rise is seen up to 16 ms ahead of the hit itself.
  return found.map((i) => i * 2 + 16);
};
const near = (x, i) => Math.max(...x.subarray(i, i + 20)) / top(x);
// Any drum onset, then named by whether the thump or the body leads.
const all = [...onsets(low, () => true), ...onsets(noise, () => true)]
  .sort((a, b) => a - b)
  .filter((at, i, list) => !i || at - list[i - 1] > 60);
// A modern kick has as much 200 Hz body as a snare, so sound alone cannot
// name it. The track's own beat grid can: the snare is on two and four.
const kick = [],
  snare = [];
for (const at of all) {
  const i = at / 2 - 8;
  if (near(body, i) < 0.45 && near(low, i) < 0.6) continue;
  if (near(noise, i) < 0.2) continue;
  const { d, pos } = boardAt(start + at * 48).reduce((a, b) =>
    b.d.playing && b.level > a.level ? b : a,
  );
  const beats = (pos - d.marks.grid) / ((rate * 60) / d.marks.bpm);
  const half = ((beats % 2) + 2) % 2;
  (Math.abs(half - 1) < 0.13 ? snare : kick).push(at);
}
const meta = { start: Number(from), seconds: Number(length) };
writeFileSync(
  path.join(out, "slice.json"),
  JSON.stringify({
    ...meta,
    packets,
    bins,
    truth: { kick, snare, covered: covered / frames },
  }),
);
console.log(
  name,
  packets.length + " packets,",
  Object.keys(bins).length + " waveforms,",
  kick.length + " kicks and " + snare.length + " snares in the drum stems,",
  Math.round((covered / frames) * 100) + "% covered",
);
