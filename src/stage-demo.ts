import type { Packet } from "./stage-tracks";

// One 64-beat D&B phrase. The fake bins and the transport share the same
// grid so the break, marker and audible landing line up on every deck.
const demoBpm = 174;
export const beatFrames = (48000 * 60) / demoBpm;
const demoRows = [
  { title: "Midnight Circuit", key: "8A", start: 0, end: 48, gain: 0.84 },
  { title: "Secret Weapon", key: "9A", start: 8, end: 48, gain: 0.58 },
  { title: "Cut Through", key: "8A", start: 32, end: 60, gain: 0.72 },
  { title: "Break Signal", key: "8B", start: 32, end: 48, gain: 0.43 },
];
export function demoPacket(at: number): Packet {
  const beat = (at / beatFrames) % 64;
  const breakLevel =
    beat >= 16 && beat < 32 ? 0.18 + (0.35 * (beat - 16)) / 16 : 1;
  const decks = demoRows.map((row, i) => {
    const playing = beat >= row.start && beat < row.end;
    const pos = Math.max(row.start, Math.min(row.end, beat)) * beatFrames;
    const gain = i === 1 ? Math.min(1, (beat - row.start) / 8) : 1;
    return {
      id: "demo-" + i,
      rev: 1,
      pos,
      speed: playing ? 1 : 0,
      remaining: 0,
      loop_in: 0,
      loop_out: 0,
      starts: Math.floor(at / (64 * beatFrames)) + 1,
      length: 64 * beatFrames,
      bpm: demoBpm,
      beat: beatFrames,
      grid: 0,
      cue: row.start * beatFrames,
      drop: 32 * beatFrames,
      key: row.key,
      title: row.title,
      artist: ["North Line", "Crate 02", "Echo Lane", "Clear Tape"][i],
      loaded_by: ["Rae", "Sol", "Sol", "Rae"][i],
      playing,
      private: i === 1,
      level: playing ? row.gain * gain * breakLevel : 0,
    };
  });
  return {
    at,
    multipleDjs: true,
    count: decks.length,
    decks,
    master: beat < 60 ? breakLevel : 0,
  };
}

export function fakeBins(id: string) {
  const n = 64 * 48,
    out = new Uint8Array(n * 4);
  const seed = Number(id.slice(-1));
  for (let b = 0; b < n; b++) {
    const beat = b / 48;
    const bar = beat % 4;
    const building = beat >= 16 && beat < 32;
    const kick = Math.exp(-Math.min(bar, (bar + 1.5) % 4) * 10);
    const snare = Math.exp(-((bar + 1) % 2) * 13);
    const hat = Math.exp(-(beat % 0.5) * 14);
    const bass = building
      ? 0.02
      : 0.14 + 0.72 * kick + 0.1 * Math.sin(beat * 4 + seed);
    const mid = building
      ? 0.13 + ((beat - 16) / 32) * hat
      : 0.22 + 0.62 * snare;
    const high = (0.12 + 0.6 * hat) * (0.8 + 0.15 * Math.cos(beat + seed));
    out[b * 4] = 255 * Math.max(bass, mid, high);
    out[b * 4 + 1] = 255 * bass;
    out[b * 4 + 2] = 255 * mid;
    out[b * 4 + 3] = 255 * high;
  }
  return out;
}
export function fakeCover(id: string) {
  const c = new OffscreenCanvas(256, 256);
  const g = c.getContext("2d")!;
  const hue = (id.charCodeAt(id.length - 1) * 47) % 360;
  const grad = g.createLinearGradient(0, 0, 256, 256);
  grad.addColorStop(0, `hsl(${hue} 70% 55%)`);
  grad.addColorStop(1, `hsl(${(hue + 90) % 360} 60% 22%)`);
  g.fillStyle = grad;
  g.fillRect(0, 0, 256, 256);
  g.fillStyle = "#ffffffcc";
  g.beginPath();
  g.arc(128, 128, 40, 0, Math.PI * 2);
  g.fill();
  return c;
}
