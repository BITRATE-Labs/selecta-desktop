import { colorOf, face, fit, ink, type Ctx } from "./stage-canvas";
import type { DeckView, Scene } from "./stage-draw";
import { defaultWaveBackground, type Layout, type Zone } from "./stage-layout";
import { DeckWave, sharpness, waveBackdrop } from "./stage-wave";

type Names = {
  title: string;
  artist: string;
  size: number;
  room: number;
  scale: number;
  /** Where the words end. */
  end: number;
  picture: OffscreenCanvas;
};
// A draft and the two sides of a Take may all use the same layer id.
// Each parsed layer has its own strip, released with its layout.
type Strip = {
  waves: DeckWave[];
  query: Zone;
  rows: (DeckView | undefined)[];
  names: Names[];
  /** Lanes the picture has room for. It glides when the DJ adds decks. */
  room: number;
  t: number;
  scale: number;
  canvas: number;
};
const strips = new WeakMap<Zone, Strip>();

const visible = (d?: DeckView): d is DeckView =>
  !!(d?.lane && d.privateTrack === false && d.id && d.length && d.bins?.length);

/** Every deck keeps its own lane, whoever is loudest. */
function find(zone: Zone, s: Scene, strip: Strip, lanes: number) {
  const { rows, query } = strip;
  let some = false;
  rows.length = lanes;
  for (let i = 0; i < lanes; i++) {
    let d: DeckView | undefined;
    if (zone.waveStyle === "mix") {
      query.deck = i;
      d = s.deck(query);
    } else d = s.deck(zone);
    rows[i] = visible(d) ? d : undefined;
    some ||= !!rows[i];
  }
  return some;
}

function glide(strip: Strip, lanes: number, t: number, still: boolean) {
  const dt = Math.max(0, Math.min(200, t - strip.t));
  strip.t = t;
  strip.room += (lanes - strip.room) * (1 - Math.exp(-dt / 150));
  if (still || Math.abs(lanes - strip.room) < 0.005) strip.room = lanes;
  return strip.room;
}

/** Title and artist on one line, left of the playhead. Painted once. */
function namesFor(
  d: DeckView,
  old: Names | undefined,
  size: number,
  room: number,
  scale: number,
): Names {
  const title = d.title.trim(),
    artist = d.artist?.trim() ?? "";
  if (
    old?.title === title &&
    old.artist === artist &&
    old.size === size &&
    old.room === room &&
    old.scale === scale
  )
    return old;
  const picture = new OffscreenCanvas(1, 1);
  const pen = picture.getContext("2d")!;
  const fonts = [face(size, 700), face(size * 0.8, 500)];
  pen.font = fonts[1];
  const share = Math.min(pen.measureText(artist).width, room * 0.38);
  const gap = artist ? size * 0.55 : 0;
  pen.font = fonts[0];
  const first = fit(pen, title, room - share - gap);
  const start = pen.measureText(first).width + gap;
  pen.font = fonts[1];
  const second = fit(pen, artist, room - start);
  const end = start + pen.measureText(second).width;
  picture.width = Math.ceil((end + 2 * size) * scale);
  picture.height = Math.ceil(2 * size * scale);
  pen.scale(scale, scale);
  pen.translate(size, size * 1.35);
  pen.lineJoin = "round";
  // A soft dark edge, no box. The words stay readable over any visual.
  for (const [text, font, color, x] of [
    [first, fonts[0], ink, 0],
    [second, fonts[1], "#dbe4ee", start],
  ] as const) {
    if (!text) continue;
    pen.font = font;
    for (const [width, shade] of [
      [0.6, "#0409132e"],
      [0.4, "#04091352"],
      [0.2, "#040913a6"],
    ] as const) {
      pen.lineWidth = size * width;
      pen.strokeStyle = shade;
      pen.strokeText(text, x, 0);
    }
    pen.fillStyle = color;
    pen.fillText(text, x, 0);
  }
  return { title, artist, size, room, scale, end, picture };
}

export function streamWave(
  ctx: Ctx,
  zone: Zone,
  s: Scene,
  w: number,
  h: number,
  layout: Layout,
) {
  if (zone.scroll === "down") {
    ctx.translate(0, h);
    ctx.rotate(-Math.PI / 2);
    [w, h] = [h, w];
  }
  if (w < 8 || h < 8) return;
  const mix = zone.waveStyle === "mix";
  const lanes = mix ? Math.max(1, s.lanes ?? s.count) : 1;
  let strip = strips.get(zone);
  if (!strip) {
    strip = {
      ...{ waves: [], query: { ...zone }, rows: [], names: [] },
      ...{ room: lanes, t: s.t, scale: 1, canvas: 0 },
    };
    strips.set(zone, strip);
  }
  const some = find(zone, s, strip, lanes);
  const room = glide(strip, lanes, s.t, !some);
  if (!some) return;
  if (strip.canvas !== ctx.canvas.width) {
    strip.canvas = ctx.canvas.width;
    strip.scale = sharpness(ctx);
  }

  // One track is as small as four. Only Fill uses the height of the layer.
  const fill = !mix || zone.waveAlign === "fill";
  // Eight stay as compact as four.
  const pitch = (n: number) =>
    fill ? h / n : Math.min(h / n, w * 0.036, (w * 0.16) / n);
  const row = pitch(room);
  const top =
    (h - row * room) *
    (zone.waveAlign === "bottom" ? 1 : zone.waveAlign === "top" ? 0 : 0.5);
  const { waves, rows, scale } = strip;
  const lane = pitch(lanes),
    sharp = Math.min(1, scale),
    tall = Math.max(4, Math.round(lane * sharp));
  const back = zone.waveBackground ?? defaultWaveBackground(zone.waveStyle);
  const opacity = ctx.globalAlpha;
  const named = zone.trackNames && zone.titles !== "never";
  const size = Math.round(Math.min(lane * 0.8, lane * 0.52 * zone.titleScale));
  const inset = w * 0.025;
  for (let i = 0; i < lanes; i++) {
    const d = rows[i];
    if (!d) continue;
    const y = top + i * row;
    const names =
      named && d.title.trim()
        ? (strip.names[i] = namesFor(
            ...([d, strip.names[i], size, w * 0.42, scale] as const),
          ))
        : undefined;
    ctx.globalAlpha = opacity * d.lane!;
    waveBackdrop(ctx, back, "#040913", 0, y, w, row);
    (waves[i] ??= new DeckWave()).draw(
      ...([ctx, d, zone.beats, colorOf(layout, d.index)] as const),
      ...([0, y, w, row, sharp, tall] as const),
      names ? inset + names.end : 0,
    );
    if (names)
      ctx.drawImage(
        names.picture,
        ...([inset - size, y + row / 2 - size] as const),
        ...([
          names.picture.width / scale,
          names.picture.height / scale,
        ] as const),
      );
  }
  ctx.globalAlpha = opacity;
}
