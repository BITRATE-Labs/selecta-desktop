/** Peak is sqrt(amplitude). The three bands are sqrt(RMS). Restore linear
 * values first so a short full-scale hit does not flatten a whole pixel.
 * `tops` holds the loudest single bin of each band. */
function linear(raw: Uint8Array, first: number, end: number) {
  const begin = Math.max(0, first),
    stop = Math.min(raw.length / 4, end);
  let l = 0,
    m = 0,
    h = 0,
    peak = 0,
    displaced = 0,
    topLow = 0,
    topMid = 0,
    topHigh = 0;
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
    if (low > topLow) topLow = low;
    if (mid > topMid) topMid = mid;
    if (high > topHigh) topHigh = high;
  }
  const full = 255 * 255;
  const n = stop - begin > 0 ? stop - begin : 1;
  return {
    low: Math.sqrt(l / n) / full,
    mid: Math.sqrt(m / n) / full,
    high: Math.sqrt(h / n) / full,
    crest: (0.38 * peak + (0.62 * displaced) / n) / full,
    tops: [topLow / full, topMid / full, topHigh / full],
  };
}

type Levels = ReturnType<typeof linear>;

function shoulder({ low, mid, high, crest }: Levels, scale: number) {
  const rms = Math.sqrt(low * low + mid * mid + high * high);
  // A gentle shoulder preserves headroom even at sustained full scale.
  // Leave some of the instant attack in the outline of quiet passages.
  const intensity = (0.12 * crest + 1.53 * rms) * scale;
  return intensity < 0.65
    ? intensity * (0.53 + (0.47 * intensity) / 0.65)
    : intensity <= 0.765
      ? intensity
      : 0.765 + (0.195 * (intensity - 0.765)) / (0.195 + intensity - 0.765);
}

/** Height of the single-colour outline, from 0 to just below 1. */
export function envelope(
  raw: Uint8Array,
  first: number,
  end: number,
  scale = 1,
) {
  return shoulder(linear(raw, first, end), scale);
}

/** 3 Band classic: one outline, shared out between the bands. Each value is
 * the top edge of its band, with highs outside mids outside lows. */
export function classicBands(
  raw: Uint8Array,
  first: number,
  end: number,
  scale = 1,
) {
  const all = linear(raw, first, end);
  const height = shoulder(all, scale);
  // Keep sub-bass legible on short lanes. Weight only the color boundaries.
  const a = all.low * 1.35,
    b = all.mid;
  const sum = a + b + all.high * 1.1 || 1;
  return {
    low: (height * a) / sum,
    mid: (height * (a + b)) / sum,
    high: height,
  };
}

/** A column can be shorter than one bass cycle, so the lows also hold over
 * the last `span` bins. They never look ahead, or a kick would show early. */
function heldBass(
  raw: Uint8Array,
  first: number,
  end: number,
  low: number,
  span: number,
) {
  if (!(span > end - first)) return low;
  const to = Math.min(raw.length / 4, Math.ceil(end)),
    from = Math.max(0, Math.round(end - span));
  let sum = 0;
  for (let i = from; i < to; i++) sum += (raw[i * 4 + 1] * raw[i * 4 + 1]) ** 2;
  return to > from
    ? Math.max(low, Math.sqrt(sum / (to - from)) / (255 * 255))
    : low;
}

// Selecta's gentle band split leaves some bass in the mids.
const bodyOnly = (mid: number, low: number) => Math.max(0, mid - 0.1 * low);

/** Each band's own height, from 0 to 1. Rekordbox draws every band against
 * that band's level in the whole track, so `levels` comes from bandLevels.
 * The curves were fitted to the three-band data it stores. */
export function bandHeights(
  raw: Uint8Array,
  first: number,
  end: number,
  levels = usualLevels,
  bassSpan = 0,
) {
  const all = linear(raw, first, end);
  const low = heldBass(raw, first, end, all.low, bassSpan);
  const m = bodyOnly(all.mid, low) / levels[1],
    h = all.high / levels[2];
  return {
    low: 0.886 * Math.tanh(0.902 * (low / levels[0]) ** 0.964),
    mid: 0.873 * Math.tanh(0.887 * m ** 1.21),
    high: 0.794 * Math.tanh(0.747 * h * h),
  };
}

/** The whole-track view stacks the bands instead: lows, then mids on top of
 * them, then highs. Each value is the top edge of its band. Fitted to one
 * track in Rekordbox. */
export function stackedBands(
  raw: Uint8Array,
  first: number,
  end: number,
  levels = usualLevels,
) {
  const all = linear(raw, first, end);
  const low = 0.465 * (all.low / levels[0]) ** 0.767;
  const mid = low + 0.253 * (bodyOnly(all.mid, all.low) / levels[1]) ** 1.162;
  const high = mid + 0.21 * (all.high / levels[2]) ** 1.048;
  return {
    low: Math.min(1, low),
    mid: Math.min(1, mid),
    high: Math.min(1, high),
  };
}

const share = (v: number, most = 1) => 255 * Math.min(most, v);

/** Rekordbox's RGB: bass drives red, mids green and treble blue. Each is
 * measured against the level of the whole moment, then clips, so a steady
 * mix goes pale and one band alone goes pure. Mids stop at 0.7. Fitted to
 * pictures of one track in Rekordbox 7.3 and checked on another. The ink uses
 * levels before any gain, so fitting a quiet track keeps its colours. */
export function rgbColumn(
  raw: Uint8Array,
  first: number,
  end: number,
  scale = 1,
  bassSpan = 0,
  tintSpan = 0,
) {
  const all = linear(raw, first, end);
  const height = Math.min(
    1,
    1.4 * scale * Math.sqrt(all.low ** 2 + all.mid ** 2 + all.high ** 2),
  );
  // A colour needs about 12 ms of sound, or every wiggle gets its own.
  const from = Math.min(first, end - tintSpan);
  const tint = from < first ? linear(raw, from, end) : all;
  const low = heldBass(raw, first, end, all.low, bassSpan);
  // Undo the overlap between Selecta's gentle band filters.
  const l = Math.max(0, low - 0.28 * tint.mid),
    m = Math.max(0, tint.mid - 0.16 * low),
    h = Math.max(0, tint.high - 0.17 * tint.mid);
  const whole = Math.sqrt((0.85 * l) ** 2 + m * m + (1.08 * h) ** 2) || 1;
  return {
    height,
    ink: [
      share((1.15 * l) / whole),
      share((0.83 * m) / whole, 0.7),
      share((2.24 * h) / whole),
    ],
  };
}

/** The whole-track RGB view shows the loudest instant of each band. The
 * tallest band sets the height and the others mix in by their share. */
export function rgbOverview(
  raw: Uint8Array,
  first: number,
  end: number,
  scale = 1,
) {
  const [low, mid, high] = linear(raw, first, end).tops;
  const l = 1.87 * low ** 1.62,
    m = 3.57 * bodyOnly(mid, low) ** 1.62,
    h = 5.39 * high ** 1.62;
  const most = Math.max(l, m, h);
  const full = Math.min(1, most) || 1;
  return {
    height: Math.min(1, most * scale),
    ink: [l, m, h].map((v) => 0.94 * share(Math.min(1, v / full) ** 0.69)),
  };
}

/** The phase offsets are counts of whole four-beat bars and whole groups
 * of sixteen. They never displace a beat or change when playback starts. */
export function division(beatIndex: number, bars = 0, groups = 0, long = true) {
  if (beatIndex % 4) return 1;
  const start = beatIndex - 4 * bars;
  if (start % 16) return 4;
  return long && (start - 16 * groups) % 64 === 0 ? 64 : 16;
}

/** Usual sustained level of lows, mids and highs, for tracks not fitted. */
const usualLevels = [0.41, 0.33, 0.23];
type TrackScale = { gain: number; levels: number[] };
const scales = new WeakMap<Uint8Array, TrackScale>();
const loudest = (values: number[]) =>
  values.sort((a, b) => a - b)[Math.floor(0.95 * values.length)] ?? 0;
// One visual scale for the entire edit. Do not pump the wave up and down
// with the visible window. Use a high percentile of sustained energy so
// a single stray kick does not flatten the rest. This never touches audio.
function trackScale(raw: Uint8Array) {
  const previous = scales.get(raw);
  if (previous) return previous;
  const n = raw.length / 4;
  const stride = Math.max(1, Math.ceil(n / 640));
  const values: number[] = [],
    bands: number[][] = [[], [], []];
  for (let start = 0; start < n; start += stride) {
    let sum = 0;
    const power = [0, 0, 0];
    const end = Math.min(n, start + stride);
    for (let at = start * 4; at < end * 4; at += 4) {
      const a = raw[at + 1] ** 4,
        b = raw[at + 2] ** 4,
        c = raw[at + 3] ** 4;
      const mag =
        (0.12 * raw[at] ** 2 + 1.53 * Math.sqrt(a + b + c)) / (255 * 255);
      sum += mag * mag;
      power[0] += a;
      power[1] += b;
      power[2] += c;
    }
    if (sum > 0) values.push(Math.sqrt(sum / (end - start)));
    power.forEach((p, i) =>
      bands[i].push(Math.sqrt(p / (end - start)) / (255 * 255)),
    );
  }
  const loud = loudest(values);
  const gain = loud > 0 ? Math.min(4, Math.max(1, 0.77 / loud)) : 1;
  const scale = {
    gain,
    // The limits stop faint hiss from filling the lane.
    levels: usualLevels.map((usual, i) =>
      Math.min(2 * usual, Math.max(usual / (2 * gain), loudest(bands[i]))),
    ),
  };
  scales.set(raw, scale);
  return scale;
}
/** Gain that brings a quiet track's outline up. Loud tracks stay at 1. */
export const waveScale = (raw: Uint8Array) => trackScale(raw).gain;
/** The sustained level of each band, which bandHeights measures against. */
export const bandLevels = (raw: Uint8Array) => trackScale(raw).levels;
