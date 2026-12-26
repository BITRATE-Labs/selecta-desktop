// The DJ's own logo as something scenes can hold: any picture becomes a
// distance field with its colours, so the same GLSL that extrudes the Selecta
// bars can extrude it. traceMark needs no browser: Tests/shader-mark.mjs runs
// it directly.

/** Which logo scenes wear. "both" takes turns, a phrase each. */
export type Wear = "selecta" | "yours" | "both";
export type Mark = {
  /** Texels. The first row is the bottom one, as the GPU counts. */
  w: number;
  h: number;
  /** Distance to the outline in logo units, below zero inside. */
  far: Float32Array;
  /** Colours, carried on past the outline. The alpha is the piece, plus 128
   * where a detail stands out in it, such as letters on a plate. */
  paint: Uint8Array;
  /** Half the size of the textures, and of the logo in them, in logo units. */
  box: [number, number];
  half: [number, number];
  /** How far its edges round off. Thin strokes get less. */
  bevel: number;
  /** The middle of its widest part, for flying into. */
  aim: [number, number];
  /** Four colours of light from its own, most used first. Linear. */
  ink: number[][];
};
type Pixels = { data: Uint8ClampedArray | Uint8Array; w: number; h: number };

/** The same curve as hex() in glsl.ts. */
const linear = (v: number) => {
  v /= 255;
  return v * v * (v * 0.3 + 0.7);
};
export const inkOf = (c: number) =>
  [16, 8, 0].map((by) => linear((c >> by) & 255));
export const selectaInk = [0x2855cf, 0x995fff, 0xe28bff, 0x538bff].map(inkOf);

/** What to leave out: nothing, one flat colour, or only the corners. */
type Backdrop = "clear" | "card" | number[];
/**
 * A picture without transparency loses its background if that is one flat
 * colour. Otherwise the whole picture is the logo, as a card.
 */
export function backdropOf({ data, w, h }: Pixels): Backdrop {
  const n = w * h;
  let clear = 0;
  for (let i = 3; i < n * 4; i += 4) if (data[i] < 128) clear++;
  if (clear > n * 0.002) return "clear";
  const rim: number[] = [];
  for (let x = 0; x < w; x++) rim.push(x, n - 1 - x);
  for (let y = 0; y < h; y++) rim.push(y * w, y * w + w - 1);
  const middle = [0, 1, 2].map(
    (c) =>
      rim.map((i) => data[i * 4 + c]).sort((a, b) => a - b)[rim.length >> 1],
  );
  const flat = rim.filter((i) => apart(data, i * 4, middle) < 40).length;
  return flat > rim.length * 0.9 ? middle : "card";
}
const apart = (a: ArrayLike<number>, at: number, b: ArrayLike<number>) =>
  Math.hypot(a[at] - b[0], a[at + 1] - b[1], a[at + 2] - b[2]);

/** How much of each pixel is logo, 0 to 1. */
export function coverage({ data, w, h }: Pixels, behind: Backdrop) {
  const alpha = new Float32Array(w * h),
    r = Math.min(w, h) * 0.06;
  for (let i = 0; i < w * h; i++) {
    let a = data[i * 4 + 3] / 255;
    if (behind === "card") {
      const x = (i % w) + 0.5,
        y = ((i / w) | 0) + 0.5;
      const dx = Math.max(0, r - x, x - w + r),
        dy = Math.max(0, r - y, y - h + r);
      a = r - Math.hypot(dx, dy) + 0.5;
    } else if (behind !== "clear") a = (apart(data, i * 4, behind) - 24) / 48;
    alpha[i] = Math.min(1, Math.max(0, a));
  }
  return alpha;
}

/** The part of the picture with something in it, or undefined. */
export function boundsOf(alpha: Float32Array, w: number, h: number) {
  let [x0, y0, x1, y1, solid] = [w, h, 0, 0, 0];
  for (let i = 0; i < alpha.length; i++)
    if (alpha[i] >= 0.5) {
      const x = i % w,
        y = (i / w) | 0;
      [x0, x1] = [Math.min(x0, x), Math.max(x1, x + 1)];
      [y0, y1] = [Math.min(y0, y), Math.max(y1, y + 1)];
      solid++;
    }
  if (solid < 16) return;
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/**
 * Exact distance to the nearest seed, and which one, after Felzenszwalb and
 * Huttenlocher's lower envelope of parabolas. `cost` is 0 on a seed.
 */
function nearest(cost: Float64Array, w: number, h: number) {
  const from = new Int32Array(w * h),
    long = Math.max(w, h),
    f = new Float64Array(long),
    was = new Int32Array(long),
    v = new Int32Array(long),
    z = new Float64Array(long + 1);
  const line = (start: number, step: number, n: number) => {
    for (let i = 0; i < n; i++) {
      f[i] = cost[start + i * step];
      was[i] = from[start + i * step];
    }
    let k = 0;
    v[0] = 0;
    z[0] = -1e30;
    z[1] = 1e30;
    for (let q = 1; q < n; q++) {
      let s;
      do {
        const p = v[k];
        s = (f[q] - f[p] + q * q - p * p) / (2 * (q - p));
      } while (s <= z[k] && --k >= 0);
      v[++k] = q;
      z[k] = s;
      z[k + 1] = 1e30;
    }
    k = 0;
    for (let q = 0; q < n; q++) {
      while (z[k + 1] < q) k++;
      const p = v[k];
      cost[start + q * step] = (q - p) ** 2 + f[p];
      from[start + q * step] = was[p];
    }
  };
  for (let i = 0; i < w * h; i++) from[i] = i;
  for (let x = 0; x < w; x++) line(x, w, h);
  for (let y = 0; y < h; y++) line(y * w, 1, w);
  return from;
}

/** Joined-up parts, left to right. Dust of a few texels is wiped away. */
function pieces(solid: Uint8Array, w: number, h: number) {
  const of = new Int32Array(w * h).fill(-1),
    found: { x: number; size: number }[] = [],
    stack: number[] = [];
  for (let i = 0; i < w * h; i++) {
    if (!solid[i] || of[i] >= 0) continue;
    const id = found.length,
      all = [i];
    let x = 0;
    of[i] = id;
    stack.push(i);
    while (stack.length) {
      const at = stack.pop()!,
        px = at % w;
      x += px;
      for (const [to, ok] of [
        ...([[at - 1, px > 0]] as const),
        ...([[at + 1, px < w - 1]] as const),
        ...([[at - w, at >= w]] as const),
        ...([[at + w, at < w * (h - 1)]] as const),
      ])
        if (ok && solid[to] && of[to] < 0) {
          of[to] = id;
          stack.push(to);
          all.push(to);
        }
    }
    found.push({ x: x / all.length, size: all.length });
    if (all.length < 12) {
      for (const at of all) solid[at] = 0;
      found[id].x = Infinity;
    }
  }
  const order = found.map((_, i) => i).sort((a, b) => found[a].x - found[b].x);
  return {
    of,
    rank: order.reduce((r, id, i) => ((r[id] = i), r), [] as number[]),
  };
}

/**
 * Rounds off the steps that texels leave in a curve, or its sides shade in
 * pleats. No value moves by more than `most`, so hairlines stay.
 */
function smooth(far: Float32Array, w: number, h: number, most: number) {
  const was = far.slice();
  for (let pass = 0; pass < 3; pass++)
    for (const [step, from, to] of [
      [1, 1, w - 1],
      [w, 0, w],
    ])
      for (let y = step === 1 ? 0 : 1; y < (step === 1 ? h : h - 1); y++) {
        let left = far[y * w + from - step];
        for (let x = from; x < to; x++) {
          const i = y * w + x;
          if (step > 1) left = far[i - step];
          const mid = far[i];
          far[i] = (left + 2 * mid + far[i + step]) / 4;
          left = mid;
        }
      }
  for (let i = 0; i < far.length; i++)
    far[i] = Math.min(was[i] + most, Math.max(was[i] - most, far[i]));
}

/** Marks what stands out inside a piece: far from its main colour, and less of it. */
function details(paint: Uint8Array, lit: Uint8Array) {
  const by = new Map<number, number[]>();
  lit.forEach((on, i) => {
    const piece = paint[i * 4 + 3];
    if (on) (by.get(piece) ?? by.set(piece, []).get(piece)!).push(i);
  });
  for (const all of by.values()) {
    const seen = new Map<number, number>();
    let most = 0,
      main = 0;
    for (const i of all) {
      const [r, g, b] = paint.subarray(i * 4),
        key = ((r >> 5) << 6) | ((g >> 5) << 3) | (b >> 5),
        n = (seen.get(key) ?? 0) + 1;
      seen.set(key, n);
      if (n > most) [most, main] = [n, i];
    }
    const colour = [...paint.subarray(main * 4, main * 4 + 3)];
    const out = all.filter((i) => apart(paint, i * 4, colour) > 90);
    if (out.length < all.length * 0.45)
      for (const i of out) paint[i * 4 + 3] += 128;
  }
}

/** Four lights from the logo's own colours: the vivid ones first, by area. */
function inks(paint: Uint8Array, solid: Uint8Array) {
  const all: number[][] = [];
  const step = Math.max(1, Math.floor(solid.length / 60000));
  for (let i = 0; i < solid.length; i += step)
    if (solid[i]) all.push([...paint.subarray(i * 4, i * 4 + 3)]);
  // Start from colours far from each other, then let them settle.
  const means = [all[0]];
  while (means.length < 6) {
    let best = all[0],
      gap = 0;
    for (const c of all) {
      const d = Math.min(...means.map((m) => apart(c, 0, m)));
      if (d > gap) [best, gap] = [c, d];
    }
    if (gap < 44) break;
    means.push(best);
  }
  let count: number[] = [];
  for (let round = 0; round < 5; round++) {
    count = means.map(() => 0);
    const sum = means.map(() => [0, 0, 0]);
    for (const c of all) {
      let k = 0;
      means.forEach(
        (m, j) => (k = apart(c, 0, m) < apart(c, 0, means[k]) ? j : k),
      );
      count[k]++;
      c.forEach((v, j) => (sum[k][j] += v));
    }
    sum.forEach((s, k) => {
      if (count[k]) means[k] = s.map((v) => v / count[k]);
    });
  }
  const kept = means
    .map((c, k) => {
      const light = c.map(linear),
        top = Math.max(...light);
      return {
        ...{ c: light, n: count[k] },
        vivid: top < 0.02 ? 0 : 1 - Math.min(...light) / top,
      };
    })
    .filter((m) => m.n > all.length * (m.vivid > 0.7 ? 0.002 : 0.004));
  // White and grey only light a logo that has no colour.
  const vivid = kept.some((m) => m.vivid > 0.7);
  const used = kept
    .filter((m) => !vivid || m.vivid > 0.35)
    .sort((a, b) => +(b.vivid > 0.7) - +(a.vivid > 0.7) || b.n - a.n)
    .slice(0, 4)
    .map(({ c }) => {
      // As light it has to carry in the dark. Black gives white light.
      const top = Math.max(...c);
      return top < 0.02
        ? [0.8, 0.78, 0.72]
        : c.map((v) => (v / top) * Math.max(top, 0.42));
    });
  // One or two colours: the rest are deeper and paler ones of the same.
  for (let i = 0; used.length < 4; i++) {
    const c = used[i];
    used.push(i % 2 ? c.map((v) => v * 0.35 + 0.45) : c.map((v) => v * 0.45));
  }
  return used;
}

/**
 * `picture` is the logo with `margin` empty texels round it, top row first.
 * Logo units are the ones the Selecta mark uses: it is 1 high from its middle.
 */
export function traceMark(
  picture: Pixels,
  alpha: Float32Array,
  margin: number,
): Mark {
  const { w, h } = picture,
    n = w * h;
  // Wide logos get about as much area as the Selecta mark, within reason.
  const wide = (w - 2 * margin) / (h - 2 * margin),
    halfW = Math.min(
      1.6 * Math.max(1, Math.min(1.45, Math.sqrt(wide / 1.6))),
      wide,
    ),
    unit = (2 * halfW) / (w - 2 * margin);
  const solid = Uint8Array.from(alpha, (a) => +(a >= 0.5));
  const { of, rank } = pieces(solid, w, h);
  // Half-covered texels say where in them the outline runs.
  const out = new Float64Array(n),
    in_ = new Float64Array(n),
    full = new Float64Array(n);
  let any = false;
  for (let i = 0; i < n; i++) {
    const a = solid[i] || alpha[i] < 0.5 ? alpha[i] : 0;
    out[i] = a <= 0.02 ? 1e20 : a >= 0.98 ? 0 : Math.max(0, 0.5 - a) ** 2;
    in_[i] = a >= 0.98 ? 1e20 : a <= 0.02 ? 0 : Math.max(0, a - 0.5) ** 2;
    full[i] = solid[i] && a > 0.9 ? 0 : 1e20;
    any ||= !full[i];
  }
  // Strokes so thin that nothing is fully covered keep the colour they have.
  if (!any) for (let i = 0; i < n; i++) if (solid[i]) full[i] = 0;
  nearest(out, w, h);
  nearest(in_, w, h);
  const colour = nearest(full, w, h);
  const far = new Float32Array(n),
    paint = new Uint8Array(n * 4);
  let deep = 0,
    at = 0;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x,
        to = (h - 1 - y) * w + x,
        d = Math.sqrt(out[i]) - Math.sqrt(in_[i]);
      far[to] = d * unit;
      if (d < deep) [deep, at] = [d, i];
      const c = colour[i];
      for (let k = 0; k < 3; k++) paint[to * 4 + k] = picture.data[c * 4 + k];
      paint[to * 4 + 3] = Math.min(127, rank[of[c]] ?? 0);
    }
  smooth(far, w, h, 0.35 * unit);
  // Dots and hairlines can vanish in the rounding.
  if (!far.some((d) => d < 0))
    throw Error("There is no logo to see in this picture.");
  // A black logo on a black stage is no logo. Turn it over to bone white.
  let top = 0;
  const lit = new Uint8Array(n);
  for (let i = 0; i < n; i++) lit[i] = +(far[i] < 0);
  for (let i = 0; i < n; i++)
    if (lit[i]) top = Math.max(top, ...paint.subarray(i * 4, i * 4 + 3));
  if (top < 72)
    for (let i = 0; i < n * 4; i++)
      if (i % 4 < 3) paint[i] = [238, 234, 224][i % 4] - paint[i];
  details(paint, lit);
  return {
    ...{ w, h, far, paint },
    box: [(w / 2) * unit, (h / 2) * unit],
    half: [(w / 2 - margin) * unit, (h / 2 - margin) * unit],
    bevel: Math.min(0.07, Math.max(0.012, -deep * unit * 0.45)),
    aim: [
      ((at % w) + 0.5 - w / 2) * unit,
      (h / 2 - ((at / w) | 0) - 0.5) * unit,
    ],
    ink: inks(paint, lit),
  };
}

const LONG = 1024,
  MARGIN = 24;
type Traced = Mark | string;
/** Traces in a worker, so the live picture goes on: it takes half a second. */
function traceAside(picture: Pixels, alpha: Float32Array) {
  return new Promise<Mark>((done, fail) => {
    const worker = new Worker(new URL("./mark-worker.ts", import.meta.url), {
      type: "module",
    });
    worker.onmessage = ({ data }: MessageEvent<Traced>) => {
      worker.terminate();
      if (typeof data === "string") fail(Error(data));
      else done(data);
    };
    worker.onerror = () => {
      worker.terminate();
      fail(Error("Your logo cannot be read. Try saving it as PNG."));
    };
    worker.postMessage({ picture, alpha, margin: MARGIN }, [
      picture.data.buffer as ArrayBuffer,
      alpha.buffer as ArrayBuffer,
    ]);
  });
}
/** Reads a picture the page can load. Throws, in words, if there is no logo. */
export async function readMark(url: string): Promise<Mark> {
  const img = new Image();
  img.src = url;
  await img.decode().catch(() => {
    throw Error("Your logo cannot be read. Try saving it as PNG.");
  });
  // An SVG without a size still has proportions.
  const iw = img.naturalWidth || 1024,
    ih = img.naturalHeight || 1024;
  if (iw * ih > 1e8) throw Error("Your logo is too large.");
  const read = (w: number, h: number, draw: number[]) => {
    const ctx = new OffscreenCanvas(w, h).getContext("2d", {
      willReadFrequently: true,
    })!;
    ctx.imageSmoothingQuality = "high";
    const [x, y, dw, dh] = draw;
    ctx.drawImage(img, x, y, dw, dh);
    return { data: ctx.getImageData(0, 0, w, h).data, w, h };
  };
  // Once to find it, once more to have only it, as sharp as it comes.
  const k = Math.min(1, LONG / Math.max(iw, ih)),
    w = Math.max(1, Math.round(iw * k)),
    h = Math.max(1, Math.round(ih * k));
  const rough = read(w, h, [0, 0, w, h]),
    behind = backdropOf(rough),
    found = boundsOf(coverage(rough, behind), w, h);
  if (
    !found ||
    Math.min(found.w, found.h) < 3 ||
    Math.max(found.w / found.h, found.h / found.w) > 40
  )
    throw Error("There is no logo to see in this picture.");
  const s = (LONG - 2 * MARGIN) / Math.max(found.w, found.h);
  const cw = Math.max(8, Math.round(found.w * s)),
    ch = Math.max(8, Math.round(found.h * s));
  const sharp = read(cw, ch, [-found.x * s, -found.y * s, w * s, h * s]);
  return traceAside(...pad(sharp, coverage(sharp, behind), MARGIN));
}
/** Room round the logo, so that distances have somewhere to be. */
export function pad(
  { data, w, h }: Pixels,
  alpha: Float32Array,
  m: number,
): [Pixels, Float32Array] {
  const W = w + 2 * m,
    H = h + 2 * m,
    more = new Uint8ClampedArray(W * H * 4),
    cover = new Float32Array(W * H);
  for (let y = 0; y < h; y++) {
    more.set(data.subarray(y * w * 4, (y + 1) * w * 4), ((y + m) * W + m) * 4);
    cover.set(alpha.subarray(y * w, (y + 1) * w), (y + m) * W + m);
  }
  return [{ data: more, w: W, h: H }, cover];
}
