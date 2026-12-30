/** Peak is sqrt(amplitude). The three bands are sqrt(RMS). Restore linear
 * values first so a short full-scale hit does not flatten a whole pixel. */
function linear(raw: Uint8Array, first: number, end: number) {
  const begin = Math.max(0, first),
    stop = Math.min(raw.length / 4, end);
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
  const full = 255 * 255;
  const n = stop - begin > 0 ? stop - begin : 1;
  return {
    low: Math.sqrt(l / n) / full,
    mid: Math.sqrt(m / n) / full,
    high: Math.sqrt(h / n) / full,
    crest: (0.38 * peak + (0.62 * displaced) / n) / full,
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

/** The bins of a column, each in one column only. Sharing the bins at the
 * edges would fill the gaps between hits. An edge right on a bin must not
 * change sides with the rounding of the next redraw. */
const within = (first: number, end: number) => {
  const from = Math.max(0, Math.floor(first + 1e-6));
  return [from, Math.max(from + 1, Math.floor(end + 1e-6))];
};

type Held = { from: number; bands: Float32Array };
/** Bands that jump up with a hit and then sink over `decay` bins, as in
 * Rekordbox. Highs sink in about half that time. They never look ahead, or a kick would show early. Covers the
 * bins from `first` to `end`, starting early enough to catch older hits. */
export function heldBands(
  raw: Uint8Array,
  first: number,
  end: number,
  decay: number,
  gain = 1,
): Held {
  const stop = Math.min(raw.length / 4, Math.ceil(end)),
    from = Math.max(0, Math.floor(first - 8 * decay));
  const bands = new Float32Array(Math.max(0, stop - from) * 3);
  const keep = Math.exp(-1 / decay),
    keepHigh = Math.exp(-1.875 / decay),
    unit = gain / (255 * 255);
  let low = 0,
    mid = 0,
    high = 0;
  for (let i = from, at = 0; i < stop; i++) {
    const p = i * 4;
    low = Math.max(raw[p + 1] * raw[p + 1] * unit, low * keep);
    mid = Math.max(raw[p + 2] * raw[p + 2] * unit, mid * keep);
    high = Math.max(raw[p + 3] * raw[p + 3] * unit, high * keepHigh);
    bands[at++] = low;
    bands[at++] = mid;
    bands[at++] = high;
  }
  return { from, bands };
}

/** Each band's own height, from 0 to 1. Like Rekordbox this stays close to
 * the real level, with a small correction per band from bandReach. The curves
 * were fitted to the three-band data Rekordbox stores for 20 tracks and
 * checked on 20 others. The highs were also fitted to the height of each hit,
 * since the smallest average error alone draws the snares too low. */
export function bandHeights(
  { from, bands }: Held,
  first: number,
  end: number,
  reach = usualReach,
) {
  let l = 0,
    m = 0,
    h = 0;
  const [a, b] = within(first, end);
  const stop = Math.min(bands.length, 3 * (b - from));
  for (let p = 3 * Math.max(0, a - from); p < stop; p += 3) {
    if (bands[p] > l) l = bands[p];
    if (bands[p + 1] > m) m = bands[p + 1];
    if (bands[p + 2] > h) h = bands[p + 2];
  }
  // At close zoom, follow the envelope between measurements. Start each
  // attack at its own bin, never in the preceding silence.
  if (end - first < 1 && a > from && a - from < bands.length / 3) {
    const p = 3 * (a - from - 1);
    const t = Math.min(1, end - a);
    l = bands[p] + (l - bands[p]) * t;
    m = bands[p + 1] + (m - bands[p + 1]) * t;
    h = bands[p + 2] + (h - bands[p + 2]) * t;
  }
  const low = reach[0] * 1.131 * Math.tanh(1.245 * l ** 0.827),
    mid = reach[1] * 1.36 * Math.tanh(1.479 * bodyOnly(m, l) ** 1.113),
    high = reach[2] * 0.96 * Math.tanh(27 * h ** 2.38);
  // Selecta's softer band filters blur loud and quiet together a little.
  const spread = (Math.max(low, mid, high) / 0.6) ** 0.08;
  return {
    low: Math.min(0.965, low * spread),
    mid: Math.min(0.965, mid * spread),
    high: Math.min(0.965, high * spread),
  };
}

/** The whole-track view stacks the bands instead: lows, then mids on top of
 * them, then highs. Each value is the top edge of its band. Fitted to one
 * track in Rekordbox. A pixel shows one slice of the sound under it, as thin
 * as Rekordbox's 1,200 columns. A mean of it all would level out the beats. */
export function stackedBands(
  raw: Uint8Array,
  first: number,
  end: number,
  levels = usualLevels,
) {
  const slice = raw.length / 4 / 1200;
  const all = linear(raw, first, Math.min(end, first + slice));
  const low = 0.465 * (all.low / levels[0]) ** 0.767;
  const mid = low + 0.253 * (bodyOnly(all.mid, all.low) / levels[1]) ** 1.162;
  const high = mid + 0.21 * (all.high / levels[2]) ** 1.048;
  // Spread loud and quiet sections a little further apart.
  const spread = (high / 0.72) ** 0.12;
  return {
    low: Math.min(1, low * spread),
    mid: Math.min(1, mid * spread),
    high: Math.min(1, high * spread),
  };
}

const share = (v: number, most = 1) => 255 * Math.min(most, v);

// The signed trace leaves space between cycles. At ordinary playing zooms
// we shade behind it with the same 12 ms window already used for colour.
// The soft shoulder keeps the body visible without flattening the attacks.
function rgbBody(now: Levels, tint: Levels, scale: number) {
  if (!(now.low || now.mid || now.high)) return 0;
  const rms = scale * Math.sqrt(tint.low ** 2 + tint.mid ** 2 + tint.high ** 2);
  return Math.min(0.97, (2.14 * rms) / (1 + 0.94 * rms));
}

function peakHeight(all: Levels, scale: number) {
  return Math.min(
    1,
    1.4 * scale * Math.sqrt(all.low ** 2 + all.mid ** 2 + all.high ** 2),
  );
}

// Single-colour waveforms only need the outline, not the bass hold or tint.
export function columnHeight(
  raw: Uint8Array,
  first: number,
  end: number,
  scale = 1,
) {
  return peakHeight(linear(raw, first, end), scale);
}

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
  shade = false,
) {
  const all = linear(raw, first, end);
  // A colour needs about 12 ms of sound, or every wiggle gets its own.
  const from = Math.min(first, end - tintSpan);
  const tint = from < first ? linear(raw, from, end) : all;
  const height = shade ? rgbBody(all, tint, scale) : peakHeight(all, scale);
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

/** How tall the loudest single bin of each band stands in the overview. */
const overviewParts = (raw: Uint8Array, first: number, end: number) => {
  let l = 0,
    m = 0,
    h = 0;
  const stop = Math.min(raw.length, 4 * Math.ceil(end));
  for (let p = 4 * Math.floor(Math.max(0, first)); p < stop; p += 4) {
    if (raw[p + 1] > l) l = raw[p + 1];
    if (raw[p + 2] > m) m = raw[p + 2];
    if (raw[p + 3] > h) h = raw[p + 3];
  }
  const [low, mid, high] = [l, m, h].map((v) => (v / 255) ** 2);
  return [
    1.87 * low ** 1.62,
    3.57 * bodyOnly(mid, low) ** 1.62,
    5.39 * high ** 1.62,
  ];
};

/** The whole-track RGB view shows the loudest instant of each band. The
 * tallest band sets the height and the others mix in by their share. The
 * height is a mean over fixed slices of the track, or a narrow overview
 * would catch a hit in every pixel and stand at full height throughout. */
export function overviewHeight(
  raw: Uint8Array,
  first: number,
  end: number,
  scale = 1,
) {
  // The curve was fitted to an overview this many pixels wide.
  const slice = Math.max(1, raw.length / 4 / 1788);
  let height = 0,
    covered = 0;
  for (let k = Math.floor(first / slice); k * slice < end; k++) {
    const weight = Math.min(end, (k + 1) * slice) - Math.max(first, k * slice);
    if (!(weight > 1e-6 * slice)) continue;
    const parts = overviewParts(raw, k * slice, (k + 1) * slice);
    // Match the weight of the stacked overview. Apply the curve to each
    // fixed slice so resizing a pane cannot change a whole phrase's level.
    const v = Math.min(1, Math.max(...parts) * scale);
    height += weight * ((1.85 * v) / (1 + 0.85 * v));
    covered += weight;
  }
  return height / (covered || 1);
}

export function rgbOverview(
  raw: Uint8Array,
  first: number,
  end: number,
  scale = 1,
) {
  const inks = overviewParts(raw, first, end);
  const full = Math.min(1, Math.max(...inks)) || 1;
  return {
    height: overviewHeight(raw, first, end, scale),
    ink: inks.map((v) => 0.94 * share(Math.min(1, v / full) ** 0.69)),
  };
}

type Swings = { bins: Uint8Array; detail?: Uint8Array; top?: number };
const swings = new WeakMap<Uint8Array, Swings>();
const signed = (v: number) =>
  (Math.max(-127, v - 128) * Math.abs(v - 128)) / 127 ** 2;
/** Remember the highest and lowest point of the sound itself in each bin,
 * as signed sqrt(amplitude) around 128. */
export function keepSwings(
  raw: Uint8Array,
  bins?: Uint8Array,
  detail?: Uint8Array,
) {
  if (!bins?.length || bins.length * 2 !== raw.length) return;
  swings.set(raw, { bins, detail });
}
// Only a magnified, gain-corrected signed trace needs the amplitude histogram.
// Keep it off the initial desk and worker paths for the other colour modes.
function swingTop(source: Swings) {
  if (source.top != null) return source.top;
  const trace = source.detail ?? source.bins;
  const seen = new Uint32Array(129);
  for (let i = 0; i < trace.length; i += 2)
    seen[Math.max(Math.abs(trace[i] - 128), Math.abs(trace[i + 1] - 128))]++;
  let top = 127;
  for (let left = 0.005 * (trace.length / 2); top > 1; top--)
    if ((left -= seen[top]) < 0) break;
  return (source.top = (top / 127) ** 2);
}
// Compare both the four peak bytes and the two signed extremes of each bin.
// The last byte of an unfinished picture is status, never part of the drawing.
function unchanged(raw: ArrayBuffer, count: number, prior: Uint8Array) {
  const bytes = count * 6;
  if (
    prior.length !== count * 4 ||
    prior.byteOffset ||
    prior.buffer.byteLength < bytes
  )
    return false;
  const words = Math.floor(bytes / 4);
  const before = new Uint32Array(prior.buffer, 0, words);
  const after = new Uint32Array(raw, 0, words);
  for (let i = 0; i < before.length; i++)
    if (before[i] !== after[i]) return false;
  // An odd number of bins leaves one signed pair after the last word.
  return (
    count % 2 === 0 ||
    new DataView(prior.buffer).getUint16(bytes - 2) ===
      new DataView(raw).getUint16(bytes - 2)
  );
}
/** Read the engine's `Clip::wave`. With `arriving`, a room is still sending
 * the track and the rest is only an outline. Reuse the previous read when
 * the drawing hasn't changed so the worker and canvases can keep their tiles. */
export function readWave(raw: ArrayBuffer, prior?: Uint8Array) {
  // SWV1 wraps the normal whole-track bins and the finer signed trace.
  // Room outlines, history and older hosts retain the compact format.
  const header = new DataView(raw);
  if (raw.byteLength >= 8 && header.getUint32(0) === 0x53575601) {
    const count = header.getUint32(4, true);
    const start = 8 + 6 * count;
    const bytes = raw.byteLength - start;
    if (!count || bytes <= 0 || bytes % 2 || bytes > 1024000)
      throw Error("This waveform could not be read.");
    const bins = new Uint8Array(raw, 8, 4 * count);
    keepSwings(
      bins,
      new Uint8Array(raw, 8 + 4 * count, 2 * count),
      new Uint8Array(raw, start),
    );
    return { bins, arriving: false };
  }
  const count = Math.floor(raw.byteLength / 6),
    extra = raw.byteLength % 6;
  if (!count || extra > 1) throw Error("This waveform could not be read.");
  if (prior && unchanged(raw, count, prior))
    return { bins: prior, arriving: extra === 1 };
  const bins = new Uint8Array(raw, 0, 4 * count);
  keepSwings(bins, new Uint8Array(raw, 4 * count, 2 * count));
  return { bins, arriving: extra === 1 };
}
export const swingsOf = (raw: Uint8Array) => swings.get(raw)?.bins;
export const detailOf = (raw: Uint8Array) => swings.get(raw)?.detail;

const overviewLimit = 8192;
// Clip::even_swings stands in for a signed measurement where audio is missing.
function evenSwing(peak: number, ends: Uint8Array, i: number) {
  const reach = Math.floor((peak * 127) / 255);
  return ends[2 * i] === 128 + reach && ends[2 * i + 1] === 128 - reach;
}

export function replayOutline(data: Uint8Array) {
  const count = data.length / 4;
  if (count > overviewLimit) return false;
  const ends = swingsOf(data)!;
  for (let i = 0; i < count; i++)
    if (!evenSwing(data[4 * i], ends, i)) return false;
  return true;
}

/** Media overview groups are expanded by Clip::picture to the size of the
 * local track. Only join a group if every peak and both signed ends still
 * match that outline. A measured page can straddle a group boundary. */
export function previewGroups(data: Uint8Array) {
  const count = data.length / 4;
  const stride = Math.ceil(count / overviewLimit);
  if (
    stride <= 1 ||
    data.byteOffset ||
    data.buffer.byteLength !== 6 * count + 1
  )
    return;
  const ends = swingsOf(data)!;
  const peaks = new Uint32Array(data.buffer, 0, count);
  const groups = Math.ceil(count / stride);
  function width(i: number) {
    const group = Math.floor((i * groups) / count);
    if (i !== Math.ceil((group * count) / groups)) return 1;
    const stop = Math.ceil(((group + 1) * count) / groups);
    for (let j = i; j < stop; j++)
      if (peaks[j] !== peaks[i] || !evenSwing(data[4 * i], ends, j)) return 1;
    return stop - i;
  }
  return { width, stride };
}

/** Rekordbox's moving RGB view traces the sound itself, so every bass cycle
 * and hit stands apart. A column runs from the lowest to the highest point of
 * a short glimpse and need not touch the middle line. Both ends are signed,
 * from -1 to 1. A stem is measured against the whole track in `reference`. */
export function swingColumn(raw: Uint8Array, scale = 1, reference = raw) {
  const known = swings.get(raw);
  if (!known) return;
  const bins = known.detail ?? known.bins,
    ratio = bins.length / known.bins.length,
    top = scale > 1 ? swingTop(swings.get(reference) ?? known) : 1;
  // Raise a quiet track no further than its own loudest moments allow.
  const reach = 0.9 * Math.max(1, Math.min(scale, 1 / top));
  const level = (v: number) => Math.max(-1, Math.min(1, reach * signed(v)));
  return (first: number, end: number) => {
    first *= ratio;
    end *= ratio;
    if (end <= 0 || first >= bins.length / 2) return [0, 0];
    if (end - first < 1) {
      // Interpolate signed amplitudes between bin centres. Using the packed
      // square roots would pinch a bass cycle every time it crossed zero.
      const at = Math.max(
        0,
        Math.min(bins.length / 2 - 1, (first + end - 1) / 2),
      );
      const i = Math.floor(at),
        t = at - i;
      const p = 2 * i,
        q = Math.min(p + 2, bins.length - 2);
      return [
        level(bins[p]) * (1 - t) + level(bins[q]) * t,
        level(bins[p + 1]) * (1 - t) + level(bins[q + 1]) * t,
      ];
    }
    const [a, b] = within(first, end);
    // Every bin belongs to a column, including short hits at its far edge.
    const stop = Math.min(bins.length, 2 * b);
    let high = 0,
      low = 0;
    for (let p = 2 * a; p < stop; p += 2) {
      if (p === 2 * a || bins[p] > high) high = bins[p];
      if (p === 2 * a || bins[p + 1] < low) low = bins[p + 1];
    }
    if (2 * a >= stop) return [0, 0];
    return [level(high), level(low)];
  };
}

/** Usual sustained level of lows, mids and highs, for tracks not fitted. */
const usualLevels = [0.41, 0.33, 0.23];
/** Rekordbox stores a small gain per band and track. These come close. */
const reachOf = (levels: number[], gain = 1) =>
  [
    [0.599, 0.3],
    [0.384, 0.7],
    [0.58, 0.25],
  ].map(([k, power], i) =>
    Math.min(2, Math.max(0.8, k / (levels[i] * gain) ** power)),
  );
const usualReach = reachOf(usualLevels);
type TrackScale = { gain: number; levels: number[]; reach: number[] };
const scales = new WeakMap<Uint8Array, TrackScale>();
// Packed band values are bytes. Decode their fourth powers once instead of
// repeating three exponentiations for every bin of every arriving picture.
const energy = Float64Array.from({ length: 256 }, (_, value) => value ** 4);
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
      const a = energy[raw[at + 1]],
        b = energy[raw[at + 2]],
        c = energy[raw[at + 3]];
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
  // The limits stop faint hiss from filling the lane.
  const levels = usualLevels.map((usual, i) =>
    Math.min(2 * usual, Math.max(usual / (2 * gain), loudest(bands[i]))),
  );
  const scale = { gain, levels, reach: reachOf(levels, gain) };
  scales.set(raw, scale);
  return scale;
}
/** Gain that brings a quiet track's outline up. Loud tracks stay at 1. */
export const waveScale = (raw: Uint8Array) => trackScale(raw).gain;
/** The sustained level of each band, which stackedBands measures against. */
export const bandLevels = (raw: Uint8Array) => trackScale(raw).levels;
/** The correction per band for bandHeights, once waveScale is applied. */
export const bandReach = (raw: Uint8Array) => trackScale(raw).reach;
