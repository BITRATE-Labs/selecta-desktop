import { readHex, swatchInk, type Hex } from "./color-value";
import { readable } from "./desk-palette";
import { colorOf, face, fit, ink, type Ctx } from "./stage-canvas";
import type { DeckView } from "./stage-draw";
import type { Layout } from "./stage-layout";

type Line = {
  text: string;
  size: number;
  font: string;
  width: number;
  fitted: string;
  measured: number;
};
type Credit = {
  raw: string;
  color: Hex;
  titleColor: Hex;
  numberColor: Hex;
  title?: Line;
  artist?: Line;
};

// Only the current public lines for each deck, released with their layout.
// Deck visibility and privacy are still evaluated before every draw.
const credits = new WeakMap<Layout, Credit[]>();
export function deckInk(layout: Layout, index: number): Credit {
  let rows = credits.get(layout);
  if (!rows) credits.set(layout, (rows = []));
  const raw = colorOf(layout, index);
  const row = rows[index];
  if (row?.raw === raw) return row;
  const color = readHex(raw.slice(0, raw.length <= 5 ? 4 : 7)) ?? ink;
  return (rows[index] = {
    raw,
    color,
    titleColor: readable(color, "#252931", 5),
    numberColor: swatchInk(color),
  });
}

function fitLine(
  ctx: Ctx,
  row: Credit,
  key: "title" | "artist",
  text: string,
  width: number,
  size: number,
) {
  const old = row[key];
  if (old && old.text === text && old.size === size && old.width === width)
    return old;
  const font = face(size, key === "title" ? 700 : 600);
  ctx.font = font;
  const fitted = fit(ctx, text, width);
  return (row[key] = {
    text,
    size,
    font,
    width,
    fitted,
    measured: ctx.measureText(fitted).width,
  });
}

function byline(track: DeckView, showArtist: boolean) {
  return showArtist
    ? track.artist?.trim()
    : track.dj?.trim() || track.loadedBy?.trim();
}

function drawNames(
  ctx: Ctx,
  row: Credit,
  title: Line,
  artist: Line | "" | undefined,
  x: number,
  height: number,
  room: number,
  compact: boolean,
) {
  ctx.textAlign = "left";
  ctx.fillStyle = row.titleColor;
  ctx.font = title.font;
  ctx.fillText(title.fitted, x, height * (artist && !compact ? 0.31 : 0.49));
  if (artist) {
    ctx.fillStyle = ink;
    ctx.font = artist.font;
    if (compact) {
      ctx.textAlign = "right";
      ctx.fillText(artist.fitted, x + room, height * 0.49);
    } else ctx.fillText(artist.fitted, x, height * 0.72);
  }
}

/** Stable deck order keeps credits alongside their track throughout a mix.
 * The layer bounds are a maximum. A single track occupies just one row. */
export function nowPlaying(
  ctx: Ctx,
  tracks: DeckView[],
  w: number,
  h: number,
  layout: Layout,
  inline = false,
) {
  if (!tracks.length || w < 32 || h < 12) return;
  const step = Math.min(w * 0.195, h / tracks.length);
  // A wide stack can fit both names on one line. Keep the smaller credit
  // readable even with eight decks or a narrow custom layer.
  const compact = !inline && step < Math.max(36, w * 0.14);
  const gap = step * 0.08;
  const height = step - gap;
  const badge = height * (compact ? 0.79 : 0.64);
  const inset = (height - badge) / 2;
  const x = badge + 2 * inset;
  const room = w - x - Math.max(inset, badge / 4);
  ctx.save();
  ctx.textBaseline = "middle";
  ctx.translate(0, h - tracks.length * step);
  for (const track of tracks) {
    const credit = byline(track, inline || !!layout.streamPreset);
    const row = deckInk(layout, track.index);
    const shared = compact && credit;
    const split = shared ? room * 0.64 : room;
    const title = fitLine(
      ctx,
      row,
      "title",
      track.title,
      split,
      height * (compact ? 0.56 : 0.37),
    );
    const artist =
      credit &&
      fitLine(
        ctx,
        row,
        "artist",
        credit,
        shared ? room - split - inset : room,
        height * (compact ? 0.49 : 0.29),
      );
    const width = inline
      ? x + Math.max(title.measured, artist ? artist.measured : 0) + inset
      : w;
    ctx.fillStyle = "#070c15e8";
    ctx.beginPath();
    ctx.roundRect(0, 0, Math.min(w, width), height, height * 0.16);
    ctx.fill();
    ctx.fillStyle = row.color;
    ctx.beginPath();
    ctx.roundRect(inset, inset, badge, badge, badge * 0.18);
    ctx.fill();
    ctx.fillStyle = row.numberColor;
    ctx.font = face(badge * 0.68, 700);
    ctx.textAlign = "center";
    ctx.fillText(String(track.index + 1), height / 2, height * 0.49);
    drawNames(ctx, row, title, artist, x, height, room, compact);
    ctx.translate(0, step);
  }
  ctx.restore();
}
