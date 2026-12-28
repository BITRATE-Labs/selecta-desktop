// What a shader scene hears. The app sends short sound rows (engine
// spectrum::listen) about 30 times a second. This turns them into levels,
// drum hits, musical position, builds and drops. No browser APIs, so
// Tests/shader-signals.mjs runs it directly.
import { logoPulse } from "../logo-bars.ts";
import type { Music } from "../stage-music";
import { bassIn, mixer, nextLanding, type Moment } from "./mix.ts";
import type { cells, DeckSplit } from "./cells.ts";
import weights from "./onset-weights.json" with { type: "json" };

export type Sound = { hops: number[][]; fine: number[]; wave: number[] };
export type Signal = {
  /** Seconds. Slows to a drift while nothing plays. */
  time: number;
  /** Beats played, and 0..1 through the beat, the bar and 16 bars. */
  beat: number;
  phase: number;
  bar: number;
  phrase: number;
  phraseIndex: number;
  /** Current level per band, 0..1 against this mix's own loud parts. */
  bass: number;
  mid: number;
  high: number;
  /** The same over about a second. */
  bassSlow: number;
  midSlow: number;
  highSlow: number;
  /** Seconds that run faster with each band. Use them to move things. */
  bassTime: number;
  midTime: number;
  highTime: number;
  /** Seconds that run faster the louder it is, with inertia: for turning. */
  turned: number;
  /** 1 on the hit, then falling. */
  kick: number;
  snare: number;
  hat: number;
  /** Seconds since the last hit. */
  kickAge: number;
  snareAge: number;
  /** Hits so far. Good as random seeds and for alternating sides. */
  kicks: number;
  snares: number;
  hats: number;
  /** 0..1 over two seconds; trend is above 0 while it rises. */
  energy: number;
  trend: number;
  /** 1 in a breakdown, 0 when the bass is in. */
  calm: number;
  /** In a breakdown, yes or no. It does not flicker: on above .85 of `calm`,
   * off below .2 or on a drop. */
  quiet: boolean;
  /** 0..1 over the last eight bars of a breakdown. */
  build: number;
  /**
   * Beats to a drop the waveform promises and the room will hear, on whichever
   * deck. It counts from 8 and no loud note on the way cancels it. 99 when none
   * is due.
   */
  due: number;
  /** The deck it is on, or -1. */
  dueDeck: number;
  /** 0..1: how hard that drop will hit, or the last one did. It is less where
   * another deck's bass plays through it. */
  punch: number;
  /** Every fader is down and that drop is still on its way. */
  hush: boolean;
  /** Another deck drops on the same beat: a double is coming. */
  twin: boolean;
  /** Beats to that double, from any distance and however late it is known. */
  twinDue: number;
  /** How many tracks have a cell of the picture: more than one is a mix. */
  cells: number;
  /** 1 if the last drop broke the cells of three or more into shards. */
  broke: number;
  /** The deck that dropped last was on its way in. */
  entered: boolean;
  /** Seconds to the first drop of a track that is coming in, from any distance
   * and at its real speed. 99 when there is none. */
  dueSec: number;
  /** 0 to 0.35: how far that drop's scene has opened inside this one. It closes
   * again if the drop is called off. */
  grow: number;
  /** The lead deck came in over another and has not dropped yet. */
  intro: boolean;
  /** The deck coming in, or -1. */
  into: number;
  /** Things that just happened in the mix: how many, the last, and its deck. */
  moments: number;
  moment: Moment;
  momentDeck: number;
  /** 1 as the bass comes back, falling to 0 over four bars. */
  drop: number;
  dropAge: number;
  drops: number;
  /** The loudest deck, and how much is playing at all. */
  deck: number;
  on: number;
};
export type Feed = {
  signal: Signal;
  /** 64 log bands from 30 Hz to 16 kHz, now and smoothed, 0..1. */
  spectrum: Float32Array;
  slow: Float32Array;
  /** 256 points of the waveform, -1..1. */
  wave: Float32Array;
  /** Half heights of the four logo bars, in logo units. */
  bars: Float32Array;
  /** Linear colours: two of the track that has the room, two of the next. */
  tints: Float32Array;
  /** The cells of the picture, one for each track that is heard. */
  cells: ReturnType<typeof cells>["state"];
  /** 0 to 1: how far the cells have closed in before the hit. Set by the
   * show. */
  close?: number;
};

const clamp = (x: number, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, x));
const step = (a: number, b: number, x: number) => {
  const t = clamp((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};
const ease = (v: number, to: number, ms: number, up: number, down: number) =>
  v + (to - v) * (1 - Math.exp(-ms / (to > v ? up : down)));
const HOP = 512 / 48;
/** Quieter rows than this (dB) are noise between tracks. */
const FLOOR = -60;

/** Where the bass comes back after a quiet stretch, in beats from the grid. */
const landings = new WeakMap<Uint8Array, Map<string, number[]>>();
export function landingsOf(bins: Uint8Array, perBeat: number, grid: number) {
  const key = perBeat.toFixed(3) + ":" + grid.toFixed(1);
  let known = landings.get(bins);
  if (!known) landings.set(bins, (known = new Map()));
  let found = known.get(key);
  if (found) return found;
  const count = Math.floor(((bins.length >> 2) - grid) / perBeat);
  const beats = Array.from({ length: Math.max(0, count) }, (_, b) => {
    let sum = 0,
      n = 0;
    const end = grid + (b + 1) * perBeat;
    for (let i = Math.max(0, Math.round(grid + b * perBeat)); i < end; i++) {
      sum += (bins[i * 4 + 1] / 255) ** 2;
      n++;
    }
    return n ? sum / n : 0;
  });
  const loud = [...beats].sort((a, b) => a - b)[Math.floor(count * 0.8)] || 1;
  const mean = (a: number, b: number) => {
    const part = beats.slice(Math.max(0, a), b);
    return part.reduce((x, y) => x + y, 0) / Math.max(1, part.length);
  };
  found = [];
  for (let b = 8; b + 8 <= beats.length; b++)
    if (
      beats[b] > 0.55 * loud &&
      mean(b, b + 8) > 0.6 * loud &&
      mean(b - 8, b) < 0.35 * loud &&
      b - (found.at(-1) ?? -99) > 16
    )
      found.push(b);
  known.set(key, found);
  return found;
}

export function listener() {
  const s: Signal = {
    ...{ time: 0, beat: 0, phase: 0, bar: 0, phrase: 0, phraseIndex: 0 },
    ...{ bass: 0, mid: 0, high: 0, bassSlow: 0, midSlow: 0, highSlow: 0 },
    ...{
      turned: 0,
      bassTime: 0,
      midTime: 0,
      highTime: 0,
      kick: 0,
      snare: 0,
      hat: 0,
    },
    ...{ kickAge: 9, snareAge: 9, kicks: 0, snares: 0, hats: 0 },
    ...{
      energy: 0,
      trend: 0,
      calm: 0,
      build: 0,
      due: 99,
      drop: 0,
      dropAge: 999,
    },
    ...{ drops: 0, deck: 0, on: 0 },
    ...{ punch: 1, hush: false, entered: false, quiet: false, twin: false },
    ...{ dueDeck: -1, dueSec: 99, grow: 0, intro: false, into: -1 },
    ...{ cells: 0, broke: 0, twinDue: 99 },
    ...{ moments: 0, moment: "", momentDeck: -1 },
  };
  const mix = mixer();
  const feed: Feed = {
    signal: s,
    spectrum: new Float32Array(64),
    slow: new Float32Array(64),
    wave: new Float32Array(256),
    bars: new Float32Array([6, 10.5, 7.5, 11.5]),
    tints: mix.state.tints,
    cells: mix.state.cells,
  };
  const now = new Float32Array(64);
  const pulse = logoPulse("stage");
  // Peaks the levels are measured against: a quick set for finding hits
  // and one that outlasts a breakdown for everything a viewer sees.
  const quick = new Float32Array(8).fill(-60),
    ref = new Float32Array(8).fill(-60),
    peaks = new Float32Array(64).fill(-70);
  // The newest rows, twice over, in the order the weights expect.
  const levels = new Float32Array(56),
    rises = new Float32Array(24),
    amp = new Float32Array(8),
    recent = new Float32Array(8).fill(-60);
  let hatMean = 0.1,
    sinceHit = 999,
    sinceHat = 999,
    quietFor = 0,
    lowNow = 0,
    lowMean = 0,
    long = 0,
    spin = 0.45,
    primed = 0,
    heardAt = -Infinity,
    last = NaN,
    owed = 0,
    onLine = false,
    landing = false,
    playing = false,
    offBeat = false,
    bare = false,
    ownDue = 99,
    ownBass = true,
    dropsSeen = 0,
    drums = 1,
    sub = 0.5,
    backbeat: number | undefined;

  const dot = (b: number[]) => {
    let sum = b[80];
    for (let i = 0; i < 56; i++) sum += b[i] * levels[i];
    for (let i = 0; i < 24; i++) sum += b[56 + i] * rises[i];
    return sum;
  };
  /** One row of eight band levels in dB, 10.7 ms after the last. */
  function row(db: ArrayLike<number>) {
    levels.copyWithin(8, 0, 48);
    rises.copyWithin(8, 0, 16);
    let hat = 0,
      below = 99;
    // How far everything above the bass now stays under what it used to reach.
    // In a breakdown some of it still gets there; a mix turned down does not.
    for (let b = 0; b < 8; b++) {
      recent[b] = Math.max(db[b], recent[b] - 0.03);
      if (b > 1) below = Math.min(below, ref[b] - recent[b]);
    }
    const lower = below > 1.5 && playing && !bare ? 0.02 : 0;
    const audible = Math.max(...Array.from(db)) > FLOOR;
    for (let b = 0; b < 8; b++) {
      const h = db[b];
      quick[b] =
        h > quick[b]
          ? quick[b] + (h - quick[b]) * 0.25
          : Math.max(FLOOR, quick[b] - 0.004 - lower);
      const x = clamp((h - quick[b] + 30) / 30, 0, 1.2) ** 2;
      levels[b] = x;
      const before = Math.min(levels[16 + b], levels[24 + b], levels[32 + b]);
      rises[b] = primed > 6 ? Math.max(0, x - before) : 0;
      if (b > 5) hat += rises[b] / 2;
      // After the first seconds one pop cannot lift it far.
      const up = (h - ref[b]) * 0.12;
      ref[b] =
        h > ref[b]
          ? ref[b] + (primed > 300 ? Math.min(up, 0.25) : up)
          : Math.max(-55, ref[b] - 0.001 - lower);
      amp[b] = audible ? Math.min(1.1, 10 ** ((h - ref[b]) / 20)) : 0;
    }
    primed++;
    sinceHit += HOP;
    sinceHat += HOP;
    lowNow = Math.max(amp[0], amp[1] * 0.8);
    sub += (amp[0] - sub) * 0.007;
    const score = dot(weights.hit);
    // A drum has a body. Without one it is a hat, however loud it seems
    // in a bare breakdown.
    let body = 0;
    for (const b of [0, 1, 2, 8, 9, 10, 16, 17, 18])
      body = Math.max(body, rises[b]);
    // With the sub gone a pluck or a bass note is not a drum: ask for more, and
    // much more off the beat, where a breakdown seldom has one.
    const wary = Math.max(s.calm, step(0.36, 0.2, sub));
    if (!playing || !audible) {
      // Hiss between tracks, a live microphone or an effect tail.
    } else if (
      primed > 8 &&
      score > 1 + (offBeat ? 3.5 : 0.8) * wary &&
      body > 0.2 + 0.25 * wary &&
      sinceHit >= 130
    ) {
      sinceHit = 0;
      // Drum & bass has its snare on two and four. The deck's grid knows
      // where that is, which settles what the sound alone cannot.
      let which = dot(weights.snare);
      if (backbeat !== undefined) which += backbeat < 0.2 ? 3 : -3;
      // As hard as it is loud against the drums lately. A faint one nudges
      // the levels but does not count, so nothing tears or turns over on it.
      const loud =
        which > 0
          ? Math.max(amp[1], amp[2], amp[3])
          : Math.max(amp[0], amp[1], amp[2] * 0.7);
      drums += (loud - drums) * (loud > drums ? 0.3 : 0.02);
      const force =
        clamp(0.62 + 0.12 * (score - 1), 0, 1) *
        (1 - 0.4 * wary) *
        clamp((1.5 * loud) / Math.max(drums, 0.5), 0.25, 1);
      if (which > 0) {
        s.snare = Math.max(s.snare, force);
        if (force > 0.4) {
          s.snareAge = 0;
          s.snares++;
        }
      } else {
        s.kick = Math.max(s.kick, force);
        if (force > 0.4) {
          s.kickAge = 0;
          s.kicks++;
        }
      }
    } else if (hat > 0.16 && hat > hatMean * 1.7 && sinceHat >= 75) {
      sinceHat = 0;
      s.hat = Math.max(s.hat, clamp(0.4 + hat));
      s.hats++;
    }
    hatMean += (hat - hatMean) * 0.03;
    // A drop: the bass is back after at least two seconds without it. Drops
    // land where the waveform says, or on four-bar lines. Anywhere else the
    // bass must stay a while, so one loud note in a breakdown is not a drop.
    const sure = landing ? 0.45 : onLine ? 0.65 : 0.75;
    // One that is due lands with the first bass from its beat on, and nothing
    // in the last bar can set it off early.
    const early = s.due > 0.12 && s.due < 8;
    const lands = ownDue <= 0.12 && ownBass && lowNow > 0.5 && s.dropAge > 2;
    if (
      lands ||
      (!early && lowNow > 0.6 && lowMean > sure && quietFor > 2000)
    ) {
      s.due = ownDue = 99;
      s.drops++;
      s.dropAge = 0;
      quietFor = 0;
    }
    lowMean += (lowNow - lowMean) * (lowNow > lowMean ? 0.12 : 0.012);
    // Bass that creeps back uses the wait up instead of making a drop.
    if (lowMean < 0.45) quietFor = Math.min(quietFor + HOP, 2600);
    else if (lowMean > 0.55) quietFor = Math.max(0, quietFor - 3 * HOP);
  }

  function grid(m: Music) {
    const lead = m.decks[m.lead],
      v = lead?.v;
    const gridded = !!(m.playing && lead?.on && v);
    playing = m.playing;
    bare = m.calm > 0.5;
    backbeat = undefined;
    onLine = gridded && Math.abs(((lead.p64 + 8) % 16) - 8) < 0.8;
    const beatAt = gridded ? lead.beats - (0.04 * v!.bpm) / 60 : 0;
    offBeat = Math.abs(beatAt - Math.round(beatAt)) > 0.14;
    if (gridded && v!.bpm > 150 && v!.bpm < 190) {
      // The hit is heard about 30 ms after it leaves the deck.
      const half = lead.beats - (0.03 * v!.bpm) / 60;
      backbeat = Math.abs((((half % 2) + 2) % 2) - 1);
    }
    return gridded;
  }

  function fillGaps(t: number, ms: number, m: Music) {
    // The headphone analyser can hold the tap. Use the waveform instead.
    if (t - heardAt > 250 && m.playing) {
      owed = Math.min(owed + ms, 100);
      const db = (x: number) => Math.max(-70, 40 * Math.log10(x + 1e-3));
      const [a, b, c] = [db(m.bass), db(m.mid), db(m.high)];
      for (; owed >= HOP; owed -= HOP) row([a, a, b, b, b, c, c, c]);
      for (let i = 0; i < 64; i++)
        now[i] = m.spectrum[Math.min(29, Math.floor(i / 2.13))];
      for (let i = 0; i < 256; i++)
        feed.wave[i] = m.bass * Math.sin(i / 14 + m.showBeat * 9) * 0.7;
    } else if (!m.playing) {
      // Silence arrives as silent rows; a lost feed must settle as well.
      amp.fill(0);
      now.fill(0);
      lowNow = 0;
    }
  }

  function hearMix(ms: number, m: Music, division?: DeckSplit) {
    const ears = {
      ...{ low: lowNow, mean: lowMean, dropped: s.drops > dropsSeen },
      sinceDrop: s.dropAge,
    };
    if (mix.frame(ms, m, ears, division)) {
      s.drops++;
      s.dropAge = quietFor = 0;
      ownDue = 99;
    }
    const { into, dueSec, grow, intro, hush, entered, twin, twinDue } =
      mix.state;
    Object.assign(s, {
      ...{ into, dueSec, grow, intro, hush, entered, twin, twinDue },
    });
    s.cells = feed.cells.decks.length;
    if (s.drops > dropsSeen) {
      const { at, meet, inks } = feed.cells;
      s.broke = +(meet[3] > 0.2);
      for (const x of [at, meet, inks])
        x.copyWithin(x.length / 2, 0, x.length / 2);
    }
    dropsSeen = s.drops;
    s.moments = mix.state.moments;
    s.moment = mix.state.moment;
    s.momentDeck = mix.state.momentDeck;
    s.on = ease(s.on, m.playing || hush ? 1 : 0, ms, 90, 400);
  }

  function bands(ms: number) {
    const mid = (amp[2] + amp[3] + amp[4]) / 3,
      high = (amp[5] + amp[6] + amp[7]) / 3;
    s.bass = ease(s.bass, clamp(lowNow), ms, 14, 110);
    s.mid = ease(s.mid, clamp(mid * 1.15), ms, 14, 110);
    s.high = ease(s.high, clamp(high * 1.2), ms, 8, 70);
    s.bassSlow = ease(s.bassSlow, s.bass, ms, 500, 900);
    s.midSlow = ease(s.midSlow, s.mid, ms, 500, 900);
    s.highSlow = ease(s.highSlow, s.high, ms, 500, 900);
    for (let i = 0; i < 64; i++) {
      feed.spectrum[i] = ease(feed.spectrum[i], now[i], ms, 12, 90);
      feed.slow[i] = ease(feed.slow[i], now[i], ms, 200, 600);
    }
  }

  function motion(ms: number) {
    const fall = (x: number, tau: number) => x * Math.exp(-ms / tau);
    // A hit found since the last picture shows at full strength once.
    if (s.kickAge > 0) s.kick = fall(s.kick, 130);
    if (s.snareAge > 0) s.snare = fall(s.snare, 150);
    s.hat = fall(s.hat, 60);
    const sec = ms / 1000,
      run = sec * (0.2 + 0.8 * s.on);
    s.kickAge += Math.max(sec, 1e-6);
    s.snareAge += Math.max(sec, 1e-6);
    s.time += run;
    s.bassTime += run * (0.15 + 1.7 * s.bass);
    s.midTime += run * (0.15 + 1.7 * s.mid);
    s.highTime += run * (0.15 + 1.7 * s.high);
    const energy = 0.5 * s.bass + 0.25 * s.mid + 0.25 * s.high;
    s.energy = ease(s.energy, energy, ms, 700, 1400);
    // Exact for any frame rate: the integral of a speed that eases.
    const pace = 0.45 + 1.4 * Math.min(1, energy) * s.on,
      weight = pace > spin ? 0.35 : 0.9,
      left = Math.exp(-sec / weight);
    s.turned += pace * sec + (spin - pace) * weight * (1 - left);
    spin = pace + (spin - pace) * left;
    long = ease(long, energy, ms, 6000, 6000);
    s.trend = clamp((s.energy - long) * 3, -1, 1);
    return energy;
  }

  function breakdown(ms: number, m: Music) {
    const { hush } = s;
    s.calm = ease(
      s.calm,
      // A fill or a pickup kick in the last bars does not end a breakdown.
      !m.playing && !hush
        ? 0
        : Math.min(ownDue, mix.state.due) < 8 && !mix.state.running
          ? 1
          : step(0.6, 0.35, lowMean),
      ms,
      600,
      90,
    );
    s.quiet = s.calm > (s.quiet ? 0.2 : 0.85) && s.dropAge > 0;
  }

  function position(m: Music, gridded: boolean) {
    const lead = m.decks[m.lead];
    // Position. The count keeps running through a change of deck.
    const beats = m.showBeat - s.beat;
    s.beat = m.showBeat;
    s.dropAge += Math.max(0, beats);
    s.drop = Math.max(0, 1 - s.dropAge / 16) ** 1.5 * s.on;
    s.phase = gridded ? lead.phase : 0;
    s.bar = gridded ? lead.bar / 4 : 0;
    s.phrase = gridded ? lead.p64 / 64 : 0;
    s.phraseIndex = Math.floor(m.showBeat / 64);
    s.deck = Math.max(0, m.lead);
  }

  function anticipate(ms: number, m: Music, gridded: boolean) {
    const lead = m.decks[m.lead];
    let coming = m.tension;
    landing = false;
    ownBass = bassIn(lead);
    const next = gridded ? nextLanding(lead) : NaN;
    if (!Number.isNaN(next)) {
      const left = next - lead.beats;
      landing = Math.abs(left) < 1;
      coming = Math.max(coming, Math.min(1, 1 - left / 32));
      // Armed by the waveform alone: a build may keep a light kick. Held until
      // the bass is in or a beat late.
      // With two decks in the room, mix.ts calls the drops.
      if (left > 8 || left < -0.9 || s.intro || mix.state.company) ownDue = 99;
      else if (ownDue < 99 || left > 0.5) ownDue = left;
    } else ownDue = 99;
    s.due = Math.min(ownDue, mix.state.due);
    s.punch = ownDue < mix.state.due ? 1 : mix.state.punch;
    s.dueDeck =
      s.due === 99 ? -1 : ownDue < mix.state.due ? m.lead : mix.state.dueDeck;
    const rising = clamp(2 * (s.highSlow + s.midSlow) - 1);
    s.build = ease(
      s.build,
      s.calm * (coming > 0 ? coming : 0.35 * rising),
      ms,
      250,
      60,
    );
  }

  return {
    feed,
    /** Sound rows from the app, as they arrive. */
    hear(sound: Sound, t: number) {
      heardAt = t;
      for (const h of sound.hops) row(h);
      for (let i = 0; i < 64; i++) {
        const db = sound.fine[i] ?? -120;
        peaks[i] = Math.max(-62, db, peaks[i] - 0.012);
        now[i] = clamp((db - peaks[i] + 36) / 36) ** 1.5;
      }
      for (let i = 0; i < 256; i++) feed.wave[i] = (sound.wave[i] ?? 0) / 127;
    },
    /** Call once per picture, after stage-music has read the same decks. */
    frame(t: number, m: Music, division?: DeckSplit): Feed {
      const ms = Number.isFinite(last) ? clamp(t - last, 0, 200) : 0;
      last = t;
      const gridded = grid(m);
      fillGaps(t, ms, m);
      hearMix(ms, m, division);
      bands(ms);
      const energy = motion(ms);
      breakdown(ms, m);
      position(m, gridded);
      anticipate(ms, m, gridded);
      pulse(t, energy * s.on, s.bass * s.on, s.kick * s.on).forEach(
        ({ height }, i) => (feed.bars[i] = height / 2),
      );
      return feed;
    },
  };
}
