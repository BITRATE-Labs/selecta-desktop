/** Peak is sqrt(amplitude). The three bands are sqrt(RMS). Restore linear
 * values first so a short full-scale hit does not flatten a whole pixel. */
export function envelope(
  raw: Uint8Array,
  first: number,
  end: number,
  scale = 1,
) {
  const limit = raw.length / 4;
  const begin = Math.max(0, first),
    stop = Math.min(limit, end);
  let l = 0,
    m = 0,
    h = 0,
    peak = 0,
    displaced = 0;
  for (let i = Math.floor(begin); i < stop; i++) {
    const weight = Math.min(i + 1, stop) - Math.max(i, begin);
    const p = i * 4;
    const top = raw[p] * raw[p],
      low = raw[p + 1] * raw[p + 1],
      mid = raw[p + 2] * raw[p + 2],
      high = raw[p + 3] * raw[p + 3];
    peak = Math.max(peak, top);
    displaced += top * weight;
    l += low * low * weight;
    m += mid * mid * weight;
    h += high * high * weight;
  }
  const n = stop - begin;
  if (!(n > 0) || (!peak && !l && !m && !h))
    return { height: 0, low: 0, mid: 0 };
  const full = 255 * 255;
  const rms = Math.sqrt((l + m + h) / n) / full;
  const crest = (0.38 * peak + (0.62 * displaced) / n) / full;
  // A gentle shoulder preserves headroom even at sustained full scale.
  // Leave some of the instant attack in the outline of quiet passages.
  const intensity = (0.12 * crest + 1.53 * rms) * scale;
  const height =
    intensity < 0.65
      ? intensity * (0.53 + (0.47 * intensity) / 0.65)
      : intensity <= 0.765
        ? intensity
        : 0.765 + (0.195 * (intensity - 0.765)) / (0.195 + intensity - 0.765);
  // Keep sub-bass legible on short lanes. Weight only the color boundaries.
  const a = Math.sqrt(l) * 1.35,
    b = Math.sqrt(m),
    c = Math.sqrt(h) * 1.1;
  const mag = Math.max(1e-6, a + b + c);
  return { height, low: (height * a) / mag, mid: (height * (a + b)) / mag };
}

/** The phase offsets are counts of whole four-beat bars and whole groups
 * of sixteen. They never displace a beat or change when playback starts. */
export function division(beatIndex: number, bars = 0, groups = 0, long = true) {
  if (beatIndex % 4) return 1;
  const start = beatIndex - 4 * bars;
  if (start % 16) return 4;
  return long && (start - 16 * groups) % 64 === 0 ? 64 : 16;
}

// One visual scale for the entire edit. Do not pump the wave up and down
// with the visible window. Use a high percentile of sustained energy so
// a single stray kick does not flatten the rest. This never touches audio.
const scales = new WeakMap<Uint8Array, number>();
export function waveScale(raw: Uint8Array) {
  const previous = scales.get(raw);
  if (previous !== undefined) return previous;
  const n = raw.length / 4;
  const stride = Math.max(1, Math.ceil(n / 640));
  const values: number[] = [];
  for (let start = 0; start < n; start += stride) {
    let sum = 0;
    const end = Math.min(n, start + stride);
    for (let at = start * 4; at < end * 4; at += 4) {
      const a = raw[at + 1] ** 2,
        b = raw[at + 2] ** 2,
        c = raw[at + 3] ** 2;
      const mag =
        (0.12 * raw[at] ** 2 + 1.53 * Math.sqrt(a * a + b * b + c * c)) /
        (255 * 255);
      sum += mag * mag;
    }
    if (sum > 0) values.push(Math.sqrt(sum / (end - start)));
  }
  values.sort((a, b) => a - b);
  const loud = values[Math.floor(0.95 * values.length)] ?? 0;
  const scale = loud > 0 ? Math.min(4, Math.max(1, 0.77 / loud)) : 1;
  scales.set(raw, scale);
  return scale;
}
