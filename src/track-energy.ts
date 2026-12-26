import type { Song } from "./api";

// Estimate sustained intensity, not loudness. The byte stream is Clip::bands:
// peak amplitude, then bass, body and treble RMS, all square-root packed.
export function trackEnergy(
  song: Song,
  bins?: Uint8Array,
): { level: number; reason: string } | undefined {
  if (song.remote || !(bins instanceof Uint8Array) || bins.length % 4) return;
  const count = bins.length / 4;
  if (count < 256 || count > 64000) return;

  // The upper tail of the active peaks sets the reference. A single clipped
  // transient shouldn't depress the whole rating. Include internal rests in
  // the averages, since they affect how continuously the track drives a set.
  const histogram = new Uint32Array(256);
  let active = 0,
    start = 0,
    end = 0;
  for (let i = 0; i < bins.length; i += 4) {
    if (bins[i] < 12 || !(bins[i + 1] || bins[i + 2] || bins[i + 3])) continue;
    if (!active) start = i;
    end = i + 4;
    histogram[bins[i]]++;
    active++;
  }
  if (active < Math.max(32, count * 0.01)) return;
  const span = (end - start) / 4;
  if (span < 256) return;
  let peak = 255;
  let remaining = Math.ceil(active * 0.05);
  while (peak > 0 && (remaining -= histogram[peak]) > 0) peak--;
  const scale = 1 / (peak * peak);
  let bass = 0,
    treble = 0,
    density = 0,
    attacks = 0;
  let lastLow = 0,
    lastMid = 0,
    lastHigh = 0;
  for (let i = start; i < end; i += 4) {
    const low = Math.min(1, bins[i + 1] ** 2 * scale);
    const mid = Math.min(1, bins[i + 2] ** 2 * scale);
    const high = Math.min(1, bins[i + 3] ** 2 * scale);
    bass += low;
    treble += high;
    density += Math.sqrt(low * low + mid * mid + high * high);
    if (i > start)
      attacks +=
        Math.max(0, low - lastLow) +
        Math.max(0, mid - lastMid) +
        Math.max(0, high - lastHigh);
    lastLow = low;
    lastMid = mid;
    lastHigh = high;
  }
  // Cap each contribution so a flat bass tone or a lone drum hit can't
  // stand in for a full, rhythmically active mix. These are heuristics.
  const movement = Math.min(0.19, (4 * attacks) / span);
  const body = Math.min(0.42, density / span, 0.26 + 2 * movement);
  const lows = Math.min(0.23, (0.75 * bass) / span);
  const highs = Math.min(0.16, (1.8 * treble) / span);
  const level = Math.min(
    5,
    1 + Math.floor(5 * (body + lows + highs + movement)),
  );
  const reason =
    body < 0.15
      ? "Sparse waveform"
      : movement >= 0.09
        ? "Frequent attacks"
        : "Sustained sound";
  return {
    level,
    reason: lows >= 0.15 ? reason + " with strong bass" : reason,
  };
}
