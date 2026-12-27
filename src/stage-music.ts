// What the show reacts to, worked out once per frame from deck state only:
// beat, bar and phrase phase from the grid and the projected position, band
// energy from the waveform bins under the playhead, who is audible, bars to
// the drop, the drop release, loops and breakdowns. No wall-clock
// oscillators: time only enters through smoothing, so a stopped deck is
// still and a scratch scrubs everything with it.
import type { DeckView } from "./stage-draw";

export type DeckMusic = {
  v?: DeckView;
  /** A track with a beat grid. */
  on: boolean;
  /** Beats since the grid's first beat (fractional). */
  beats: number;
  /** 0..1 inside the beat, 0..4 inside the bar. */
  phase: number;
  bar: number;
  /** Beats since the phrase started, under 64. */
  p64: number;
  /** Index of the phrase; scene changes follow it. */
  phrase: number;
  /** Band energy under the playhead, 0..1, before the fader. */
  peak: number;
  low: number;
  mid: number;
  high: number;
  /** Smoothed audibility (0..1) and share of the audible picture. */
  audible: number;
  weight: number;
  /** Bars to the drop mark; NaN when there is none to count to. */
  toDrop: number;
  /** Beats since the drop was crossed while playing; NaN otherwise. */
  sinceDrop: number;
  looping: boolean;
  loopBeats: number;
  /** How quiet the bass is around the playhead against the whole track. */
  calm: number;
  // Internal.
  id: string;
  presence: number;
  advance: number;
};
export type Music = {
  decks: DeckMusic[];
  count: number;
  /** Index of the deck that owns the picture, -1 when none is loaded. */
  lead: number;
  /** Decks clearly audible together (1 solo, 2 double, ... ). */
  stack: number;
  /** Continuous transport for the whole stage. Unwrap loops and ignore seeks. */
  showBeat: number;
  playing: boolean;
  /** Normalised, smoothed energy 0..1 (attack ~60 ms, release ~300 ms). */
  bass: number;
  mid: number;
  high: number;
  energy: number;
  /** Lead deck's beat pulse 0..1, zero when stopped or calm. */
  pulse: number;
  /** Build into the lead deck's drop: 0..1 over the last 8 bars. */
  tension: number;
  barsLeft: number;
  /** Drop release: 1 at the drop, falling to 0 over 16 beats. */
  release: number;
  /** Beats since the drop, for the shock rings; NaN when none. */
  sinceDrop: number;
  /** Breakdown: calm, wide, slow. */
  calm: number;
  /** Look index (phrase-driven) and the previous one while blending. */
  scene: number;
  prevScene: number;
  blend: number;
  /** Brightness for large fills, slew-limited so nothing flashes. */
  field: number;
  /** 30 bands, 0..1, from the master spectrum or the decks' bins. */
  spectrum: Float32Array;
  master: number;
  lastSignal: number;
  brightness: number;
  cross: number;
  /** A newly audible lead track, aged in its own beats (title card). */
  announce: { deck: number; id: string; from: number; age: number };
};

const fresh = (): DeckMusic => ({
  on: false,
  beats: 0,
  phase: 0,
  bar: 0,
  p64: 0,
  phrase: 0,
  peak: 0,
  low: 0,
  mid: 0,
  high: 0,
  audible: 0,
  weight: 0,
  toDrop: NaN,
  sinceDrop: NaN,
  looping: false,
  loopBeats: 0,
  calm: 0,
  id: "",
  presence: 0,
  advance: 0,
});

export const music: Music = {
  decks: [],
  count: 0,
  lead: -1,
  stack: 0,
  showBeat: 0,
  playing: false,
  bass: 0,
  mid: 0,
  high: 0,
  energy: 0,
  pulse: 0,
  tension: 0,
  barsLeft: NaN,
  release: 0,
  sinceDrop: NaN,
  calm: 0,
  scene: 0,
  prevScene: 0,
  blend: 1,
  field: 0.2,
  spectrum: new Float32Array(30),
  master: 0,
  lastSignal: -Infinity,
  brightness: 0,
  cross: 0,
  announce: { deck: -1, id: "", from: 0, age: 99 },
};

const mod = (a: number, n: number) => ((a % n) + n) % n;
const clamp = (x: number, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, x));
export const smoothstep = (a: number, b: number, x: number) => {
  const t = clamp((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};
/** One-pole smoothing with separate attack and release times (ms). */
const ease = (
  v: number,
  target: number,
  dt: number,
  up: number,
  down: number,
) => v + (target - v) * (1 - Math.exp(-dt / (target > v ? up : down)));

/** Max of each band over bins [a, b), 0..1. Bins are sqrt-scaled bytes. */
const tap = new Float32Array(4);
export function binsAt(bins: Uint8Array, a: number, b: number) {
  const n = bins.length >> 2;
  let i = Math.max(0, Math.floor(a));
  const end = Math.min(n, Math.max(i + 1, Math.ceil(b)));
  tap.fill(0);
  for (; i < end; i++)
    for (let k = 0; k < 4; k++) {
      const x = bins[i * 4 + k];
      if (x > tap[k]) tap[k] = x;
    }
  for (let k = 0; k < 4; k++) tap[k] /= 255;
  return tap;
}

// A loud-section reference per track: the 90th percentile of the bass.
const references = new WeakMap<Uint8Array, number>();
function lowReference(bins: Uint8Array) {
  let r = references.get(bins);
  if (r !== undefined) return r;
  const n = bins.length >> 2,
    stride = Math.max(1, Math.floor(n / 2000));
  const values: number[] = [];
  for (let i = 0; i < n; i += stride) values.push(bins[i * 4 + 1]);
  values.sort((a, b) => a - b);
  r = Math.max(24, values[Math.floor(values.length * 0.9)] ?? 0) / 255;
  references.set(bins, r);
  return r;
}
/** Mean bass over [a, b) in bins, 0..1. */
function meanLow(bins: Uint8Array, a: number, b: number) {
  const n = bins.length >> 2;
  const from = Math.max(0, Math.floor(a)),
    to = Math.min(n, Math.ceil(b));
  if (to <= from) return 0;
  const stride = Math.max(1, Math.floor((to - from) / 96));
  let sum = 0,
    count = 0;
  for (let i = from; i < to; i += stride) {
    sum += bins[i * 4 + 1];
    count++;
  }
  return sum / count / 255;
}

const peaks = { bass: 0.3, mid: 0.3, high: 0.3, spec: 0.3 };
const raw = new Float32Array(30);
let lastT = NaN;

export type Inputs = {
  t: number;
  count: number;
  view: (i: number) => DeckView | undefined;
  spectrum?: number[];
  master: number;
  cross: number;
};

function masterSignal(m: Music, input: Inputs, bands: number[] | undefined) {
  // The room clock can send an empty peak between two audio callbacks.
  // Bridge only a short gap backed by an audible spectrum, never a pause.
  const silent = bands && !bands.some((db) => db > -90);
  if (silent || input.t < m.lastSignal) m.lastSignal = -Infinity;
  else if (input.master > 0.0001) m.lastSignal = input.t;
  return (
    !silent &&
    (input.master > 0.0001 || (!!bands && input.t - m.lastSignal < 150))
  );
}

function loadDeck(d: DeckMusic, v: DeckView | undefined) {
  const id = v?.id ?? "";
  const continuous = id === d.id && v?.rev === d.v?.rev;
  if (!continuous) Object.assign(d, fresh(), { id });
}

function quietDeck(d: DeckMusic, dt: number) {
  d.audible = ease(d.audible, 0, dt, 60, 350);
  d.presence = ease(d.presence, 0, dt, 150, 800);
  d.peak = d.low = d.mid = d.high = 0;
  d.toDrop = d.sinceDrop = NaN;
  d.looping = false;
}

function position(
  d: DeckMusic,
  v: DeckView,
  wasPlaying: boolean | undefined,
  sounding: boolean,
  dt: number,
) {
  const previous = d.beats;
  d.beats = (v.pos - v.grid) / v.beat;
  d.looping = v.loop_out > v.loop_in;
  d.loopBeats = d.looping ? (v.loop_out - v.loop_in) / v.beat : 0;
  const distance = d.beats - previous;
  const advance = distance < 0 && d.looping ? distance + d.loopBeats : distance;
  // A seek must not fling the entire picture forward, nor fire a drop.
  // At 300 BPM a 30 fps frame moves less than 0.17 beat.
  const traveled =
    !!wasPlaying && v.playing && advance >= 0 && advance <= dt * 0.005 + 0.04;
  if (sounding && traveled) d.advance = advance;
  d.phase = mod(d.beats, 1);
  d.bar = mod(d.beats, 4);
  return traveled;
}

function phrase(d: DeckMusic, v: DeckView) {
  // Until the phrases are known, count from the grid.
  const n = v.lines?.findLastIndex((at) => at <= v.pos) ?? -1;
  d.phrase = n < 0 ? Math.floor(d.beats / 64) : n;
  d.p64 =
    n < 0 ? mod(d.beats, 64) : Math.min(63.99, (v.pos - v.lines![n]) / v.beat);
}

function energyAt(d: DeckMusic, v: DeckView) {
  // Band energy under the playhead: a frame's worth of bins either side.
  if (v.bins && v.bins.length >= 4) {
    const n = v.bins.length >> 2,
      at = (v.pos / v.length) * n,
      w = Math.max(1, (1600 / v.length) * n);
    const e = binsAt(v.bins, at - w, at + w);
    d.peak = e[0];
    d.low = e[1];
    d.mid = e[2];
    d.high = e[3];
    // Breakdown: mean bass over two bars around the playhead.
    const span = ((8 * v.beat) / v.length) * n;
    const ratio =
      meanLow(v.bins, at - span * 0.5, at + span * 0.5) / lowReference(v.bins);
    d.calm = smoothstep(0.62, 0.32, ratio);
  } else d.peak = d.low = d.mid = d.high = d.calm = 0;
}

function countDrop(d: DeckMusic, v: DeckView, follow: boolean) {
  const lastTo = d.toDrop;
  // Bars to the drop, as the deck shows it: through a loop, not past one.
  const drop = v.drop;
  if (drop > 0 && !(d.looping && drop >= v.loop_out)) {
    let dist = drop - v.pos;
    if (dist < 0 && d.looping && drop >= v.loop_in)
      dist += v.loop_out - v.loop_in;
    d.toDrop = dist / (4 * v.beat);
  } else d.toDrop = NaN;
  // Compare the preceding countdown to actual travel. Inside a loop the
  // new countdown already points to the next pass, even on a crossing.
  if (!follow || !Number.isFinite(d.toDrop)) d.sinceDrop = NaN;
  else if (lastTo > 0 && lastTo * 4 <= d.advance + 1e-6)
    d.sinceDrop = Math.max(0, d.advance - lastTo * 4);
  else if (Number.isFinite(d.sinceDrop)) {
    d.sinceDrop += d.advance;
    if (d.sinceDrop > 64) d.sinceDrop = NaN;
  }
}

function track(
  d: DeckMusic,
  v: DeckView,
  dt: number,
  master: boolean,
  playing: boolean,
) {
  const wasPlaying = d.v?.playing;
  const sameDrop = d.v?.drop === v.drop;
  const wasAudible = d.v && d.v.level > 0.001 && playing;
  d.v = v;
  const sounding = master && v.playing && v.level > 0.001;
  const traveled = position(d, v, wasPlaying, sounding, dt);
  phrase(d, v);
  energyAt(d, v);
  const lv = sounding ? v.level : 0;
  d.audible = ease(d.audible, smoothstep(0.012, 0.07, lv), dt, 60, 350);
  d.presence = ease(d.presence, d.audible * Math.sqrt(lv), dt, 150, 800);
  countDrop(d, v, !!(sounding && wasAudible && traveled && sameDrop));
  return sounding;
}

function chooseLead(m: Music, total: number, playing: boolean, dt: number) {
  const wasLive = m.playing;
  m.playing = playing;
  m.brightness = ease(m.brightness, playing ? 1 : 0, dt, 90, 300);
  let lead = m.lead >= m.count || !m.decks[m.lead]?.on ? -1 : m.lead,
    stack = 0;
  for (let i = 0; i < m.count; i++) {
    const d = m.decks[i];
    d.weight = total > 1e-4 ? d.presence / total : 0;
    if (d.audible > 0.5 && d.presence > 0.08) stack++;
    // A deck must be clearly more present to take the picture over.
    if (playing && takesOver(d, m.decks[lead])) lead = i;
  }
  m.lead = lead;
  m.stack = stack;
  if (playing && wasLive && lead >= 0) m.showBeat += m.decks[lead].advance;
}
function takesOver(d: DeckMusic, prev: DeckMusic | undefined) {
  if (!d.on || !d.v?.playing || d.v.level <= 0.001) return false;
  return (
    !prev?.v?.playing ||
    prev.v.level <= 0.001 ||
    d.presence > prev.presence * 1.25 + 0.02
  );
}

function levels(
  m: Music,
  dt: number,
  bass: number,
  mid: number,
  high: number,
  bands: number[] | undefined,
  audibleMaster: boolean,
) {
  if (bands) {
    bass = mid = high = 0;
    for (let k = 0; k < 30; k++) {
      const energy = audibleMaster ? clamp((bands[k] + 72) / 66) : 0;
      raw[k] = energy;
      if (k < 9) bass = Math.max(bass, energy);
      else if (k < 22) mid = Math.max(mid, energy);
      else high = Math.max(high, energy);
    }
  }
  // Normalise by a slowly decaying running peak; keep a floor.
  const norm = (x: number, key: "bass" | "mid" | "high") => {
    peaks[key] = Math.max(x, peaks[key] * Math.exp(-dt / 9000), 0.12);
    return clamp(x / peaks[key]);
  };
  m.bass = ease(m.bass, norm(bass, "bass"), dt, 60, 300);
  m.mid = ease(m.mid, norm(mid, "mid"), dt, 60, 300);
  m.high = ease(m.high, norm(high, "high"), dt, 60, 300);
  m.energy = 0.55 * m.bass + 0.3 * m.mid + 0.15 * m.high;
}

function accents(m: Music, L: DeckMusic | undefined, dt: number) {
  const lv = L?.v;
  const live = !!(m.playing && L && L.on && lv?.playing && L.audible > 0.3);
  m.calm = ease(m.calm, live ? L!.calm : 0, dt, 700, 900);
  m.pulse = live
    ? Math.exp(-L!.phase * 5) * (0.35 + 0.65 * m.bass) * (1 - 0.8 * m.calm)
    : 0;
  dropPulse(m, L, live);
  return live;
}
function dropPulse(m: Music, L: DeckMusic | undefined, live: boolean) {
  m.barsLeft = live && L!.toDrop > 0 && L!.toDrop <= 8 ? L!.toDrop : NaN;
  m.tension = Number.isNaN(m.barsLeft) ? 0 : clamp(1 - m.barsLeft / 8);
  m.sinceDrop = live ? L!.sinceDrop : NaN;
  const r = m.sinceDrop >= 0 && m.sinceDrop < 16 ? 1 - m.sinceDrop / 16 : 0;
  m.release = r * r;
}
function scene(m: Music, dt: number, live: boolean) {
  // The visual phrase continues through a change of lead deck.
  const scene = Math.floor(m.showBeat / 64);
  if (scene !== m.scene) {
    m.prevScene = m.scene;
    m.scene = scene;
    m.blend = 0;
  }
  m.blend = Math.min(1, m.blend + dt / 1500);

  // Large fills: target from energy, slew-limited to 1.2 per second.
  const target = live
    ? 0.22 + 0.42 * m.energy * (1 - 0.45 * m.tension) + 0.3 * m.release
    : 0.16;
  const step = (1.2 * dt) / 1000;
  m.field += clamp(target - m.field, -step, step);
}

const bandWeights = Array.from({ length: raw.length }, (_, k) => {
  const x = k / 29;
  return {
    low: Math.max(0, 1 - x * 2.6),
    mid: Math.max(0, 1 - Math.abs(x - 0.45) * 2.4),
    high: Math.max(0, 1 - Math.abs(x - 0.85) * 2.8),
  };
});
// Add decks in order at full precision. Only round once into the raw bands.
const totals = new Float64Array(raw.length);
function estimateSpectrum(m: Music) {
  totals.fill(0);
  for (let i = 0; i < m.count; i++) {
    const d = m.decks[i];
    if (!d.on || !d.v?.bins) continue;
    const b = d.v.bins;
    const position = (d.v.pos / d.v.length) * (b.length >> 2);
    const gain = Math.min(1, d.v.level * 2.2);
    // Every fifth band uses the same neighbour. Read each just once per deck.
    for (let offset = 0; offset < 5; offset++) {
      const at = position + offset - 2;
      const e = binsAt(b, at, at + 1);
      for (let k = offset; k < totals.length; k += 5) {
        const w = bandWeights[k];
        const shape = e[1] * w.low + e[2] * w.mid + e[3] * w.high;
        totals[k] += shape * d.audible * gain;
      }
    }
  }
  raw.set(totals);
}

function spectrum(
  m: Music,
  dt: number,
  audibleMaster: boolean,
  bands: number[] | undefined,
) {
  // Spectrum: the master tap when the app sends it, else from the bins.
  if (!audibleMaster) raw.fill(0);
  else if (!bands) estimateSpectrum(m);
  let top = 0;
  for (let k = 0; k < 30; k++) top = Math.max(top, raw[k]);
  peaks.spec = Math.max(top, peaks.spec * Math.exp(-dt / 9000), 0.15);
  for (let k = 0; k < 30; k++)
    m.spectrum[k] = ease(m.spectrum[k], raw[k] / peaks.spec, dt, 60, 320);
}

function announce(m: Music, L: DeckMusic | undefined, live: boolean) {
  const lead = m.lead,
    lv = L?.v;
  // Title card: a new lead track, aged in that deck's own beats.
  const a = m.announce;
  if (live && L && L.audible > 0.6 && lv?.heard && L.id !== a.id) {
    a.deck = lead;
    a.id = L.id;
    a.from = m.showBeat;
  }
  const owner = a.deck >= 0 && a.deck < m.count ? m.decks[a.deck] : undefined;
  a.age = owner && owner.id === a.id ? Math.max(0, m.showBeat - a.from) : 99;
}

export function analyse(m: Music, input: Inputs) {
  const dt = Number.isFinite(lastT) ? clamp(input.t - lastT, 0, 200) : 0;
  lastT = input.t;
  m.count = input.count;
  while (m.decks.length < input.count) m.decks.push(fresh());
  m.decks.length = input.count;
  m.master = input.master;
  m.cross = input.cross;
  // The live tap covers 20 Hz to 20 kHz in third-octave bins. A valid
  // floor reading means silence. Only a missing tap permits approximation.
  const bands = input.spectrum?.length === 30 ? input.spectrum : undefined;
  const audibleMaster = masterSignal(m, input, bands);
  let bass = 0,
    mid = 0,
    high = 0,
    total = 0,
    playing = false;
  for (let i = 0; i < m.count; i++) {
    const d = m.decks[i];
    const v = input.view(i);
    loadDeck(d, v);
    d.advance = 0;
    d.on = !!(v && v.id && v.length && v.beat > 0);
    if (!v || !d.on) {
      d.v = v;
      quietDeck(d, dt);
      continue;
    }
    const sounding = track(d, v, dt, audibleMaster, m.playing);
    playing ||= sounding;
    const lv = sounding ? v.level : 0;
    const g = d.audible;
    bass += g * d.low * Math.min(1, lv * 2.2);
    mid += g * d.mid * Math.min(1, lv * 2.2);
    high += g * d.high * Math.min(1, lv * 2.2);
    total += d.presence;
  }
  chooseLead(m, total, playing, dt);
  levels(m, dt, bass, mid, high, bands, audibleMaster);
  const L = m.lead >= 0 ? m.decks[m.lead] : undefined;
  const live = accents(m, L, dt);
  scene(m, dt, live);
  spectrum(m, dt, audibleMaster, bands);
  announce(m, L, live);
  return m;
}
