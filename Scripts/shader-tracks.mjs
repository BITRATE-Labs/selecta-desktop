// What the Stage page knows of a track besides its deck: the waveform, the key
// and two colours of its cover. Read from the DJ's own library and files, kept
// in work/tracks, never in git and never with a title.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { coverTint } from "../src/shader/tint.ts";

const kept = path.join(import.meta.dirname, "../work/tracks");
const libraries = new Map();
function library(data) {
  if (!libraries.has(data)) {
    const file = path.join(data, "collection.json");
    const all = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
    libraries.set(data, {
      entries: new Map((all.entries ?? []).map((e) => [e.id, e])),
      hidden: new Set(all.catalog?.private_tracks ?? []),
    });
  }
  return libraries.get(data);
}
const ffmpeg = (...args) =>
  execFileSync("ffmpeg", ["-loglevel", "error", ...args], {
    maxBuffer: 1 << 30,
    stdio: ["ignore", "pipe", "ignore"],
  });

/** Clip::bands and overview() of the app, for takes that hold no waveforms. */
export function overview(x, frames = x.length >> 1) {
  const fine = Math.max(120, Math.ceil(frames / 64000)),
    stride = fine * Math.max(1, Math.ceil(Math.ceil(frames / fine) / 8192));
  const out = Buffer.alloc(Math.ceil(frames / stride) * 4);
  const low = [0, 0],
    body = [0, 0];
  const pack = (v) => Math.min(255, Math.round(Math.sqrt(v) * 255));
  for (let n = 0, at = 0; n < frames; n += stride, at += 4) {
    const end = Math.min(frames, n + stride);
    const sum = [0, 0, 0];
    let peak = 0;
    for (let i = n * 2; i < end * 2; i++) {
      const v = x[i] ?? 0,
        k = i & 1;
      low[k] += 0.020727342 * (v - low[k]);
      body[k] += 0.2502384 * (v - body[k]);
      peak = Math.max(peak, Math.abs(v));
      sum[0] += low[k] ** 2;
      sum[1] += (body[k] - low[k]) ** 2;
      sum[2] += (v - body[k]) ** 2;
    }
    out[at] = pack(peak);
    sum.forEach((s, j) => {
      out[at + 1 + j] = pack(Math.sqrt(s / (2 * (end - n))));
    });
  }
  return out;
}

/** `known` is the waveform a take kept, as base64, if it did. */
export function track(data, id, length, known) {
  const file = path.join(kept, id + ".json");
  if (existsSync(file)) return JSON.parse(readFileSync(file, "utf8"));
  const { entries, hidden } = library(data);
  const entry = entries.get(id);
  const there = entry && existsSync(entry.path);
  let bins = known,
    tints;
  if (!bins && there) {
    const pcm = ffmpeg(
      ...["-i", entry.path, "-map", "0:a:0", "-ac", "2", "-ar", "48000"],
      ...["-f", "f32le", "-"],
    );
    bins = overview(
      new Float32Array(pcm.buffer, pcm.byteOffset, pcm.length >> 2),
      length,
    ).toString("base64");
  }
  // The page is not told the cover of a private track.
  if (there && !hidden.has(id))
    try {
      const px = ffmpeg(
        ...["-i", entry.path, "-map", "0:v:0", "-frames:v", "1"],
        ...["-vf", "scale=16:16:flags=area", "-pix_fmt", "rgba"],
        ...["-f", "rawvideo", "-"],
      );
      tints = coverTint(px);
    } catch {
      // No picture in the file.
    }
  const facts = { bins, tints, key: entry?.key ?? "" };
  mkdirSync(kept, { recursive: true });
  if (bins) writeFileSync(file, JSON.stringify(facts));
  return facts;
}

// node Scripts/shader-tracks.mjs checks the waveform against known sounds.
if (import.meta.main) {
  const rows = (f) => overview(Float32Array.from({ length: 96000 }, f));
  const last = (b) => [...b.subarray(-4)];
  const steady = last(rows(() => 0.25)),
    buzz = last(rows((_, i) => (i % 4 < 2 ? 0.25 : -0.25)));
  if (steady[0] !== 128 || steady[1] < 127 || buzz[3] < 100 || buzz[1] > 40)
    throw Error("overview() is wrong: " + steady + " / " + buzz);
  console.log("ok");
}
