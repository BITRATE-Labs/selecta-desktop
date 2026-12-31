// One DJ's tile: the logo with the name below it, or the name as the logo.
import { readable } from "./desk-palette.ts";
import type { Hex } from "./color-value.ts";
import { day, night, type Logo } from "./dj-logo.ts";
import { face, fit, type Ctx } from "./stage-canvas.ts";

export type StageDj = {
  name: string;
  color: Hex;
  /** A public VRDex profile, as `handle/id`. */
  logo?: string;
};

/** A DJ whose connection drops for a moment keeps the tile. */
export const leaveMs = 4000;
export const left = (shown: StageDj[], next: StageDj[]) =>
  shown.some((dj) => !next.some(({ name }) => name === dj.name));

export type Cell = { x: number; y: number; w: number; h: number };
/** Rows of equal tiles. A short last row fills the width. */
export function cells(count: number, w: number, h: number): Cell[] {
  const shape = w / h;
  const rows =
    shape > 2.6
      ? count > 4
        ? 2
        : 1
      : shape < 1
        ? Math.ceil(count / (count > 4 ? 2 : 1))
        : count > 3
          ? 2
          : 1;
  const across = Math.ceil(count / rows);
  const gap = Math.min(w, h) * 0.037;
  // One row does not have to fill a tall space.
  const height = Math.min(
    (h - gap * (rows - 1)) / rows,
    shape > 2.6 ? h : h * 0.68,
  );
  const result: Cell[] = [];
  for (let row = 0; row < rows; row++) {
    const here = Math.min(across, count - row * across);
    const width = (w - gap * (here - 1)) / here;
    for (let i = 0; i < here; i++)
      result.push({
        x: i * (width + gap),
        y: row * (height + gap),
        w: width,
        h: height,
      });
  }
  return result;
}

/** Every way to put the words on `count` lines, in order. */
function breaks(words: string[], count: number): string[][] {
  if (count === 1) return [[words.join(" ")]];
  const all: string[][] = [];
  for (let i = 1; i <= words.length - count + 1; i++)
    for (const rest of breaks(words.slice(i), count - 1))
      all.push([words.slice(0, i).join(" "), ...rest]);
  return all;
}
/** One word that is too long for a line of its own. */
function pieces(name: string, count: number) {
  const chars = Array.from(name);
  const size = Math.ceil(chars.length / count);
  return Array.from({ length: count }, (_, i) =>
    chars.slice(i * size, (i + 1) * size).join(""),
  ).filter(Boolean);
}

export function nameLines(
  name: string,
  measure: (line: string) => number,
  w: number,
  h: number,
  largest: number,
) {
  const words = name.split(/\s+/u).filter(Boolean);
  // `measure` answers for a 100 px font.
  const sized = (lines: string[]) => ({
    lines,
    size: Math.min(
      largest,
      (100 * w) / Math.max(1, ...lines.map(measure)),
      h / lines.length / 1.06,
    ),
  });
  const best = (all: string[][]) =>
    all.map(sized).reduce((a, b) => (b.size > a.size * 1.08 ? b : a));
  const whole = best(
    [1, 2, 3].filter((n) => n <= words.length).flatMap((n) => breaks(words, n)),
  );
  if (!words.some((word) => Array.from(word).length > 12)) return whole;
  const cut = best([pieces(name, 2), pieces(name, 3)]);
  return cut.size > whole.size * 1.6 ? cut : whole;
}

function paintName(
  ctx: Ctx,
  name: string,
  color: Hex,
  w: number,
  h: number,
  u: number,
) {
  ctx.font = face(100, 800);
  const { lines, size } = nameLines(
    name,
    (line) => ctx.measureText(line).width,
    w - 44 * u,
    h - 50 * u,
    Math.min(150 * u, h * 0.42),
  );
  // Centre the capitals. A font's own middle sits lower.
  const cap = ctx.measureText("H").actualBoundingBoxAscent / 100;
  const px = Math.floor(size);
  ctx.font = face(px, 800);
  ctx.fillStyle = readable(color, night, 4.5);
  const top = (h + (cap - (lines.length - 1) * 1.06) * px) / 2;
  lines.forEach((line, i) => ctx.fillText(line, w / 2, top + i * px * 1.06));
}

/** `u` is the size of one pixel of a 1080p picture. */
export function paintTile(
  ctx: Ctx,
  { name, color }: Pick<StageDj, "name" | "color">,
  logo: Logo | undefined,
  w: number,
  h: number,
  u: number,
) {
  ctx.clearRect(0, 0, w, h);
  ctx.textAlign = "center";
  ctx.textBaseline = "alphabetic";
  ctx.imageSmoothingQuality = "high";
  ctx.fillStyle = logo?.back ?? (logo?.light ? day : night + "e8");
  ctx.beginPath();
  ctx.roundRect(0, 0, w, h, 16 * u);
  ctx.fill();
  if (!logo) return paintName(ctx, name, color, w, h, u);
  // The same visible area for every shape. Never stretched or cropped.
  const wide = w - 56 * u,
    high = h - 80 * u,
    ratio = logo.w / logo.h;
  const free = Math.sqrt(wide * high * 0.42 * ratio);
  const width = Math.min(free, wide, high * ratio),
    height = width / ratio;
  const x = (w - width) / 2,
    y = 20 * u + (high - height) / 2;
  ctx.save();
  if (logo.card) {
    ctx.beginPath();
    ctx.roundRect(x, y, width, height, Math.min(width, height) * 0.12);
    ctx.clip();
  }
  ctx.drawImage(
    logo.image,
    ...([logo.x, logo.y, logo.w, logo.h] as const),
    ...([x, y, width, height] as const),
  );
  ctx.restore();
  let size = 27 * u;
  ctx.font = face(size, 650);
  const long = ctx.measureText(name).width / (w - 28 * u);
  if (long > 1)
    ctx.font = face((size = Math.max(size * 0.68, size / long)), 650);
  ctx.fillStyle = logo.light ? "#10151f" : "#f4f7fb";
  ctx.fillText(fit(ctx, name, w - 28 * u), w / 2, h - 15 * u);
}
