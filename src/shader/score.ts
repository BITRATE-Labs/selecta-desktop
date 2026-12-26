// Numbers for a rendered clip: does the picture move with the drums, does a
// breakdown look different from a drop, and how often does it flash. Pure, so
// the lab, the tests and Node all measure the same thing.

/** One small picture, 128 x 72, in linear light, plus its motion. */
export type Frame = {
  light: number;
  motion: number;
  colour: [number, number, number];
  /** Mean brightness as the screen shows it, not linear. */
  shown: number;
  /** Brightness of every pixel, and how much more red than anything else. */
  cells: Float32Array;
  reds: Float32Array;
  /** Part of the picture in saturated red. */
  red: number;
};
export type Heard = {
  t: number;
  bass: number;
  high: number;
  calm: number;
  build: number;
  drop: number;
  drops: number;
};
/** On purpose not the limiter's grid of 160 x 90, nor a multiple of it. */
export const W = 128,
  H = 72;
const CELLS = W * H;
const linear = Float32Array.from({ length: 256 }, (_, i) => {
  const c = i / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
});

/** Reads one small RGBA picture. `last` is the one before it. */
export function look(data: Uint8ClampedArray, last?: Uint8ClampedArray): Frame {
  const cells = new Float32Array(CELLS),
    reds = new Float32Array(CELLS);
  const colour: Frame["colour"] = [0, 0, 0];
  let motion = 0,
    light = 0,
    shown = 0,
    red = 0;
  for (let c = 0; c < CELLS; c++) {
    const i = c * 4;
    const [r, g, b] = [
      linear[data[i]],
      linear[data[i + 1]],
      linear[data[i + 2]],
    ];
    light += cells[c] = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    reds[c] = Math.max(0, r - g - b);
    if (r > 0.1 && r / (r + g + b) >= 0.8) red++;
    shown +=
      (0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]) / 255;
    colour[0] += r;
    colour[1] += g;
    colour[2] += b;
    if (last)
      for (let k = 0; k < 3; k++) motion += Math.abs(data[i + k] - last[i + k]);
  }
  return {
    light: light / CELLS,
    motion: motion / (CELLS * 3 * 255),
    colour: colour.map((v) => v / CELLS) as Frame["colour"],
    shown: shown / CELLS,
    red: red / CELLS,
    ...{ cells, reds },
  };
}

/**
 * Flashes in the worst second. A flash is a pair of opposite swings of a tenth
 * or more (WCAG). A swing counts where at least a tenth of the picture swings
 * the same way within three frames, wherever it is; the rest is movement.
 * `rate` is what at least a quarter of the picture gets, and `area` the part
 * of the picture that gets more than three.
 */
export function flashRate(frames: Float32Array[], fps = 60, swing = 0.1) {
  const n = frames.length;
  const ways = [1, -1].map(() => new Uint32Array(n + 2));
  // Frame numbers of the swings, below zero for one that went down.
  const swings = Array.from({ length: CELLS }, (_, c) => {
    const at: number[] = [];
    let extreme = frames[0]?.[c] ?? 0,
      up = 0;
    for (let i = 0; i < n; i++) {
      const v = frames[i][c];
      if (up * (v - extreme) > 0) extreme = v;
      else if (Math.abs(v - extreme) >= swing) {
        up = v > extreme ? 1 : -1;
        extreme = v;
        at.push(up * (i + 1));
        ways[up > 0 ? 0 : 1][i + 1]++;
      }
    }
    return at;
  });
  const together = ways.map((w) =>
    w.map((v, i) => +(v + (w[i - 1] ?? 0) + (w[i + 1] ?? 0) >= CELLS / 10)),
  );
  const hits = swings.map((at) => {
    const kept = at.filter((i) => together[i > 0 ? 0 : 1][Math.abs(i)]);
    // Two the same way in a row are one long swing.
    return kept
      .filter((i, k) => !k || i > 0 !== kept[k - 1] > 0)
      .map((i) => Math.abs(i));
  });
  let rate = 0,
    area = 0;
  const step = Math.max(1, Math.round(fps / 10));
  for (let from = 1; from <= n; from += step) {
    const counts = hits
      .map((at) =>
        Math.floor(at.filter((i) => i >= from && i < from + fps).length / 2),
      )
      .sort((a, b) => b - a);
    rate = Math.max(rate, counts[CELLS >> 2]);
    area = Math.max(area, counts.filter((c) => c > 3).length / CELLS);
  }
  return { rate, area: Math.round(area * 100) / 100 };
}

const mean = (x: number[]) => x.reduce((a, b) => a + b, 0) / (x.length || 1);
/** Take out slow change, so a brighter section does not count as a hit. */
function quick(x: number[], span = 30) {
  return x.map(
    (v, i) => v - mean(x.slice(Math.max(0, i - span), i + span + 1)),
  );
}
export function correlate(a: number[], b: number[]) {
  const ma = mean(a),
    mb = mean(b);
  let ab = 0,
    aa = 0,
    bb = 0;
  a.forEach((v, i) => {
    ab += (v - ma) * (b[i] - mb);
    aa += (v - ma) ** 2;
    bb += (b[i] - mb) ** 2;
  });
  return aa && bb ? ab / Math.sqrt(aa * bb) : 0;
}
/** Best match with the picture up to 130 ms behind the sound. */
const follows = (picture: number[], sound: number[]) =>
  Math.max(
    ...Array.from({ length: 9 }, (_, lag) =>
      correlate(
        quick(picture).slice(lag),
        quick(sound).slice(0, sound.length - lag),
      ),
    ),
  );
const round = (x: number) => Math.round(x * 100) / 100;

export function score(
  frames: Frame[],
  heard: Heard[],
  truth: { kick: number[]; snare: number[] },
) {
  const light = frames.map((f) => f.light),
    // Motion peaks on the frame of a cut; two frames read as one move.
    motion = frames.map(
      (f, i) => (f.motion + (frames[i - 1]?.motion ?? f.motion)) / 2,
    );
  const envelope = (hits: number[]) =>
    heard.map(({ t }) => {
      const last = hits.filter((h) => h <= t).at(-1);
      return last === undefined ? 0 : Math.exp((last - t) / 120);
    });
  const sounds = {
    kick: envelope(truth.kick),
    drums: envelope([...truth.kick, ...truth.snare].sort((a, b) => a - b)),
    bass: heard.map((h) => h.bass),
    highs: heard.map((h) => h.high),
  };
  // How far brightness jumps on a kick, against the clip's mean brightness.
  const jumps = truth.kick
    .map((t) => {
      const i = Math.round(((t - heard[0].t) * 60) / 1000);
      if (i < 0 || i >= light.length) return NaN;
      const before = light.slice(Math.max(0, i - 5), i + 1),
        after = light.slice(i + 1, i + 10);
      return after.length && before.length
        ? Math.max(...after) - Math.min(...before)
        : 0;
    })
    .filter((v) => v === v)
    .sort((a, b) => a - b);
  const part = (pick: (h: Heard) => boolean) => {
    const f = frames.filter((_, i) => pick(heard[i]));
    if (f.length < 30) return;
    return {
      light: round(mean(f.map((x) => x.light)) * 100) / 100,
      motion: round(mean(f.map((x) => x.motion)) * 100) / 100,
      colour: [0, 1, 2].map((k) => mean(f.map((x) => x.colour[k]))),
    };
  };
  const calm = part((h) => h.calm > 0.6),
    dropped = part((h) => h.drop > 0.15);
  const hue = (c: number[]) => c.map((v) => v / (c[0] + c[1] + c[2] || 1));
  return {
    follows: Object.fromEntries(
      Object.entries(sounds).map(([name, sound]) => [
        name,
        {
          light: round(follows(light, sound)),
          motion: round(follows(motion, sound)),
        },
      ]),
    ),
    pulse: round(
      (jumps[Math.floor(jumps.length / 2)] ?? 0) / Math.max(1e-4, mean(light)),
    ),
    light: round(mean(light)),
    motion: round(mean(motion)),
    breakdownToDrop:
      calm && dropped
        ? {
            light: round(dropped.light / Math.max(1e-3, calm.light)),
            motion: round(dropped.motion / Math.max(1e-3, calm.motion)),
            // 0 is the same mix of colours, 2 shares none.
            colour: round(
              hue(calm.colour).reduce(
                (sum, v, k) => sum + Math.abs(v - hue(dropped.colour)[k]),
                0,
              ),
            ),
          }
        : undefined,
    // How far the whole screen jumps within two frames of each drop.
    dropJumps: heard.flatMap((h, i) =>
      i > 5 && h.drops > heard[i - 1].drops
        ? round(
            Math.max(...frames.slice(i, i + 3).map((f) => f.shown)) -
              frames[i - 1].shown,
          )
        : [],
    ),
    flashes: flashRate(frames.map((f) => f.cells)),
    redFlashes: flashRate(frames.map((f) => f.reds)),
  };
}
