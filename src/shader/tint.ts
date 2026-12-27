// Two colours for a track, as linear light: from its cover, else its key, else
// the four of the logo that is worn. No browser APIs, so Tests/shader-mix.mjs runs it.

const linear = (x: number) =>
  x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
const hex = (...list: number[]) =>
  list
    .flatMap((c) => [c >> 16, (c >> 8) & 255, c & 255])
    .map((x) => linear(x / 255));
const selecta = hex(0x2855cf, 0x995fff, 0xe28bff, 0x538bff);
let worn = selecta;
/** Four colours for tracks that have none. Without them, Selecta's. */
export const wearTints = (ink?: number[][]) => {
  worn = ink?.flat() ?? selecta;
};
/** Decks side by side get different halves of the logo. */
const half = (deck: number) => worn.slice((deck % 2) * 6, (deck % 2) * 6 + 6);

function hue(h: number, s: number, l: number) {
  const f = (n: number) => {
    const k = (n + h / 30) % 12;
    return linear(
      l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1)),
    );
  };
  return [f(0), f(8), f(4)];
}

/** Tonics by pitch, C first, as they sit on the Camelot wheel. */
const majors = [8, 3, 10, 5, 12, 7, 2, 9, 4, 11, 6, 1],
  minors = [5, 12, 7, 2, 9, 4, 11, 6, 1, 8, 3, 10];
/** Keys that mix well sit side by side, and so do their colours. */
export function keyTint(key: string): number[] | undefined {
  const text = key.trim().replaceAll("♭", "b").replaceAll("♯", "#");
  let n: number, minor: boolean;
  const wheel = /^0?([1-9]|1[0-2])([AB])$/i.exec(text),
    note = /^([A-G])([#b]?)\s*(m|min|minor|maj|major)?$/i.exec(text);
  if (wheel) {
    n = Number(wheel[1]);
    minor = /a/i.test(wheel[2]);
  } else if (note) {
    const pitch =
      [9, 11, 0, 2, 4, 5, 7][note[1].toUpperCase().charCodeAt(0) - 65] +
      (note[2] === "#" ? 1 : note[2] ? -1 : 0);
    minor = note[3] !== "M" && /^m(in|inor)?$/i.test(note[3] ?? "");
    n = (minor ? minors : majors)[(pitch + 12) % 12];
  } else return;
  const h = n * 30;
  return minor
    ? [...hue(h + 15, 0.8, 0.52), ...hue(h + 75, 0.75, 0.4)]
    : [...hue(h, 0.95, 0.6), ...hue(h + 60, 0.95, 0.55)];
}

/** The strongest colour in small RGBA pixels, and the one furthest from it. */
export function coverTint(px: ArrayLike<number>): number[] | undefined {
  // Twelve hues, each weighed by how much colour it holds.
  const bins = Array.from({ length: 12 }, () => [0, 0, 0, 0]);
  for (let i = 0; i + 3 < px.length; i += 4) {
    const [r, g, b] = [px[i], px[i + 1], px[i + 2]];
    const top = Math.max(r, g, b),
      span = top - Math.min(r, g, b);
    if (span < 40 || top < 50) continue;
    const h =
      top === r
        ? (g - b) / span + 6
        : top === g
          ? (b - r) / span + 2
          : (r - g) / span + 4;
    const bin = bins[Math.floor(h * 2) % 12],
      w = (span * span) / top;
    [r, g, b].forEach((x, k) => (bin[k] += (x / top) * w));
    bin[3] += w;
  }
  const first = bins.reduce((a, b) => (b[3] > a[3] ? b : a));
  if (first[3] < 200) return;
  const at = bins.indexOf(first);
  const far = (b: number[]) => {
    const apart = Math.abs(bins.indexOf(b) - at);
    return b[3] > first[3] * 0.08 ? b[3] * Math.min(apart, 12 - apart) : 0;
  };
  const second = bins.reduce((a, b) => (far(b) > far(a) ? b : a));
  const colour = (b: number[]) => b.slice(0, 3).map((x) => linear(x / b[3]));
  // One colour only: its darker self is the second.
  return far(second)
    ? [...colour(first), ...colour(second)]
    : [...colour(first), ...colour(first).map((x) => x * 0.4)];
}

/** A dull colour as a clear one of the same hue, and grey as it is. */
const vivid = (two: ArrayLike<number>) =>
  [0, 3].flatMap((i) => {
    const c = [two[i], two[i + 1], two[i + 2]],
      top = Math.max(...c),
      span = top - Math.min(...c);
    const by = span > 0.05 * top ? Math.max(1, (0.9 * top) / span) : 1;
    return c.map((x) => top - (top - x) * by);
  });

/** The colours of a track beside others, so that nobody takes two for one: from
 * its cover, else its other colour, its key, or the worn logo. Of the last four
 * no more than one is ever close to a colour that is taken. */
export function apart(
  beside: ArrayLike<number>[],
  cover: number[] | undefined,
  deck: number,
  key = "",
) {
  const pure = (c: ArrayLike<number>) => {
    const top = Math.max(c[0], c[1], c[2], 1e-4);
    return [c[0] / top, c[1] / top, c[2] / top];
  };
  const own = cover ? vivid(cover) : (keyTint(key) ?? half(deck));
  const list = [
    own,
    [...own.slice(3), ...own.slice(0, 3)],
    keyTint(key) ?? own,
    ...[half(deck), half(deck + 1), hex(0xff3022, 0xff8a3c)],
    ...[hex(0x2fe05a, 0xc8ff4a), hex(0x2a48ff, 0x3fb0ff)],
    hex(0xf2ede6, 0x9fe8ff),
  ];
  const taken = beside.map(pure);
  const far = (c: number[]) =>
    Math.min(
      9,
      ...taken.map((t) => {
        const [r, g, b] = pure(c).map((x, i) => x - t[i]);
        // Pink and violet are nearer to the eye than violet and ice.
        return Math.hypot(r, g, b, 1.5 * (0.21 * r + 0.72 * g + 0.07 * b));
      }),
    );
  return (
    list.find((c) => far(c) > 0.8) ??
    list.reduce((a, b) => (far(b) > far(a) ? b : a))
  );
}

export const tintOf = (deck: number, key = "", cover?: number[]) =>
  cover ?? keyTint(key) ?? half(deck);
