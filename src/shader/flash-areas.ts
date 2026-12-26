// Limit flashing by the processor, for pages without a graphics card. The same
// rule as limiter.ts on a coarser grid. No browser APIs, so
// Tests/shader-flash.mjs runs it directly.
import { CROWD, LEFT, STEPS, SWING } from "./flash-rule.ts";

export const W = 64,
  H = 36;
const N = W * H;
const linear = Float32Array.from({ length: 256 }, (_, i) => {
  const c = i / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
});
const clamp = (x: number, lo: number, hi: number) =>
  Math.max(lo, Math.min(hi, x));

/** Mean over a box round every area, by a running total. */
function box(from: ArrayLike<number>, rx: number, ry: number) {
  const sum = new Float64Array((W + 1) * (H + 1)),
    out = new Float32Array(N);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++)
      sum[(y + 1) * (W + 1) + x + 1] =
        from[y * W + x] +
        sum[y * (W + 1) + x + 1] +
        sum[(y + 1) * (W + 1) + x] -
        sum[y * (W + 1) + x];
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const [a, b] = [clamp(x - rx, 0, W), clamp(x + rx + 1, 0, W)],
        [c, d] = [clamp(y - ry, 0, H), clamp(y + ry + 1, 0, H)];
      out[y * W + x] =
        (sum[d * (W + 1) + b] -
          sum[c * (W + 1) + b] -
          sum[d * (W + 1) + a] +
          sum[c * (W + 1) + a]) /
        ((b - a) * (d - c));
    }
  return out;
}

/** What one kind of light (brightness, or red) has been doing. */
class Track {
  private extreme = new Float32Array(N);
  private up = new Uint8Array(N);
  /** Seconds since the last three rises. */
  private ages = [0, 1, 2].map(() => new Float32Array(N).fill(9));
  private flags = new Uint8Array(N);
  step(
    want: Float32Array,
    shown: Float32Array | undefined,
    seconds: number,
    save: boolean,
    gain: Float32Array,
  ) {
    const { extreme, up, ages, flags } = this;
    if (!shown) return void extreme.set(want);
    for (let i = 0; i < N; i++)
      flags[i] =
        (!up[i] && Math.max(want[i], shown[i]) - extreme[i] > SWING) ||
        (up[i] && ages[0][i] < 0.05)
          ? 1
          : 0;
    const crowd = box(flags, 10, 6);
    for (let i = 0; i < N; i++) {
      for (const age of ages) age[i] += seconds;
      const v = shown[i],
        by = v - extreme[i];
      if (up[i] ? by > 0 : by < 0) extreme[i] = v;
      else if (Math.abs(by) > SWING + 0.01) {
        up[i] = by > 0 ? 1 : 0;
        extreme[i] = v;
        if (by > 0 && crowd[i] > CROWD) {
          ages[2][i] = ages[1][i];
          ages[1][i] = ages[0][i];
          ages[0][i] = 0;
        }
      }
      const spent = ages[save ? 1 : 2][i] <= 1.02;
      if (!up[i] && spent && crowd[i] > CROWD && want[i] - extreme[i] > SWING)
        gain[i] = Math.min(
          gain[i],
          (extreme[i] + SWING * (save ? 0.5 : 0.7)) / want[i],
        );
    }
  }
}

export class FlashAreas {
  /** What to multiply the light of each area by, 0 to 1. */
  gain = new Float32Array(N).fill(1);
  /** Green and blue to add, so that no red is saturated. Linear light. */
  lift = new Float32Array(N);
  private light = new Track();
  private red = new Track();
  private last?: [Float32Array, Float32Array];

  /** Reads one 64 x 36 RGBA picture. `save` keeps a flash back for a drop. */
  step(data: ArrayLike<number>, seconds: number, save = false) {
    const light = new Float32Array(N),
      red = new Float32Array(N),
      gain = new Float32Array(N).fill(1);
    for (let i = 0; i < N; i++) {
      const [r, g, b] = [0, 1, 2].map((k) => linear[data[i * 4 + k]]);
      const lift = (this.lift[i] = Math.max(0, r * 0.39 - g - b) * 0.5);
      light[i] = 0.2126 * r + 0.7152 * (g + lift) + 0.0722 * (b + lift);
      red[i] = Math.max(0, r - g - b - 2 * lift);
    }
    const shown = this.last?.map((v) => v.map((x, i) => x * this.gain[i]));
    this.light.step(light, shown?.[0], seconds, save, gain);
    this.red.step(red, shown?.[1], seconds, save, gain);
    this.last = [light, red];
    // Turn a patch down only until too little of it is left to be a flash.
    const chosen = new Float32Array(N).fill(STEPS.at(-1)!);
    for (const step of STEPS.toReversed()) {
      const still = box(
        gain.map((g) => +(g + 0.001 <= step)),
        10,
        6,
      );
      for (let i = 0; i < N; i++) if (still[i] < LEFT) chosen[i] = step;
    }
    this.gain = box(chosen, 3, 3);
  }
}
