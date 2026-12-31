// What a DJ's picture looks like and how it sits on a tile. Shared by the
// Stage, the stream and the listener page. Nothing here runs while drawing a
// frame: a picture is read once and a tile is painted once.
import { contrast, type Hex } from "./color-value.ts";

export const night = "#070c15",
  day = "#eef2f8";

/** The part of a picture to show, and what belongs behind it. */
export type Look = {
  x: number;
  y: number;
  w: number;
  h: number;
  /** The flat colour the picture itself stands on. */
  back?: Hex;
  /** Dark ink that needs a light tile. */
  light: boolean;
  /** A photo or full picture. It keeps its own edges. */
  card: boolean;
};
export type Logo = Look & { image: HTMLImageElement };

const byte = (n: number) => Math.round(n).toString(16).padStart(2, "0");
const hex = (d: ArrayLike<number>, i: number): Hex =>
  `#${byte(d[i])}${byte(d[i + 1])}${byte(d[i + 2])}`;
const apart = (d: ArrayLike<number>, i: number, j: number) =>
  Math.max(
    Math.abs(d[i] - d[j]),
    Math.abs(d[i + 1] - d[j + 1]),
    Math.abs(d[i + 2] - d[j + 2]),
  );

/** The colour all round the edge, when it is one colour. */
function flatEdge(d: ArrayLike<number>, w: number, h: number) {
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x += y === 0 || y === h - 1 || w < 2 ? 1 : w - 1)
      if (apart(d, (y * w + x) * 4, 0) > 14) return false;
  return true;
}

/** `d` is a small RGBA copy of the picture. */
export function lookOf(
  d: ArrayLike<number>,
  w: number,
  h: number,
): Look | undefined {
  let clear = 0;
  for (let i = 3; i < w * h * 4; i += 4) if (d[i] < 240) clear++;
  const solid = clear <= w * h * 0.01;
  const flat = solid && flatEdge(d, w, h);
  if (solid && !flat) return { x: 0, y: 0, w, h, light: false, card: true };
  let left = w,
    top = h,
    right = -1,
    bottom = -1,
    seen = 0,
    lostOnNight = 0,
    lostOnDay = 0;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      if (flat ? apart(d, i, 0) < 30 : d[i + 3] < 24) continue;
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
      if (flat) continue;
      seen++;
      const ink = hex(d, i);
      if (contrast(ink, night) < 2) lostOnNight++;
      if (contrast(ink, day) < 2) lostOnDay++;
    }
  if (right < 0) return;
  // A sample stands for several pixels, so leave one more on each side.
  left = Math.max(0, left - 1);
  top = Math.max(0, top - 1);
  const box = {
    x: left,
    y: top,
    w: Math.min(w, right + 2) - left,
    h: Math.min(h, bottom + 2) - top,
  };
  if (flat) {
    const back = hex(d, 0);
    return { ...box, back, light: contrast(back, night) > 4.5, card: false };
  }
  return {
    ...box,
    light: lostOnNight > seen * 0.3 && lostOnNight > lostOnDay,
    card: false,
  };
}

async function read(url: string): Promise<Logo | undefined> {
  const image = new Image();
  image.src = url;
  await image.decode();
  const { naturalWidth: w, naturalHeight: h } = image;
  if (!w || !h) return;
  const k = Math.min(1, 160 / Math.max(w, h));
  const sample = new OffscreenCanvas(
    Math.max(1, Math.round(w * k)),
    Math.max(1, Math.round(h * k)),
  );
  const ctx = sample.getContext("2d", { willReadFrequently: true })!;
  ctx.drawImage(image, 0, 0, sample.width, sample.height);
  const { data } = ctx.getImageData(0, 0, sample.width, sample.height);
  const look = lookOf(data, sample.width, sample.height);
  if (!look) return;
  const sx = w / sample.width,
    sy = h / sample.height;
  return {
    ...look,
    image,
    x: look.x * sx,
    y: look.y * sy,
    w: look.w * sx,
    h: look.h * sy,
  };
}

// Where this page finds a picture. The Stage page has its own server, the
// website and the desk set theirs.
let source: (ref: string) => string | Promise<string> = (ref) => "dj/" + ref;
export function setLogoSource(next: typeof source) {
  source = next;
}
const logos = new Map<string, Promise<Logo | undefined>>();
// One at a time. A page has few connections, and waveforms need them more.
let turn: Promise<unknown> = Promise.resolve();
/** Read once per page. A failed one is asked for again after a minute. */
export function djLogo(ref: string) {
  let logo = logos.get(ref);
  if (!logo) {
    logo = turn
      .then(() => source(ref))
      .then((url) => (url ? read(url) : undefined))
      .catch(() => undefined)
      .then((found) => {
        if (!found) setTimeout(() => logos.delete(ref), 60000);
        return found;
      });
    turn = logo;
    if (logos.size >= 32) logos.delete(logos.keys().next().value!);
    logos.set(ref, logo);
  }
  return logo;
}
