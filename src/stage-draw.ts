// Draws stage zones onto one 2D canvas. Everything here must survive a
// 720p stream: near-white on near-black for anything read, colour only on
// large fills, no line thinner than 6 px, text never under 29 px (20 px caps).
import { videoMatte } from "./stage-matte";
import { composite } from "./stage-layers";
import { badge, type chromeRenderer } from "./stage-brand";
import { fabric } from "./stage-fabric";
import { drawBand, drawPlayer } from "./stage-booth";
import { music } from "./stage-music";
import { clipFrame, copiedFrame, mediaRect } from "./stage-live";
import { shaderPicture } from "./shader/stage";
import type { PreviewPerformance } from "./stage-resolution";
import { drawMedia } from "./stage-effects";
import { Painter, type Lane } from "./wave-painter";
import type { Anchor } from "./transport-view";
import type { Layout, Zone } from "./stage-layout";

type Ctx = CanvasRenderingContext2D;
/** One deck as the page sees it this frame. */
export type DeckView = {
  index: number;
  id: string;
  rev: number;
  length: number;
  pos: number;
  bpm: number;
  beat: number;
  grid: number;
  barOffset: number;
  phraseOffset: number;
  drop: number;
  cue: number;
  key: string;
  title: string;
  artist?: string;
  loadedBy?: string;
  playing: boolean;
  privateTrack: boolean;
  /** Audible at some point since it loaded. */
  heard: boolean;
  /** Halo, smoothed 0..1 with a slow release. */
  glow: number;
  /** Post-fader level, smoothed (attack ~60 ms, release ~350 ms). */
  level: number;
  /** The same as it arrived. */
  raw?: number;
  /** 1 is one second of the file each second; jog and brake move it. */
  speed?: number;
  /** The channel fader and low EQ: 1 is up and flat, 0 is down and cut. */
  fader?: number;
  low?: number;
  /** Which parts sound: 1 drums, 2 vocal, 4 instruments, 8 bass, 16 others. */
  parts?: number;
  /** False when nobody knows where the beats are. */
  hasGrid?: boolean;
  /** Two linear colours from the cover. */
  tints?: number[];
  bins?: Uint8Array;
  cover?: CanvasImageSource;
  loop_in: number;
  loop_out: number;
};
export type Scene = {
  performance?: PreviewPerformance;
  frame?: Anchor;
  t: number;
  /** Decks the app reports; zones past this draw a placeholder. */
  count: number;
  deck: (zone: Zone) => DeckView | undefined;
  background?: HTMLCanvasElement;
  chrome?: ReturnType<typeof chromeRenderer>;
  windowFrame?: ImageBitmap;
  image: (src: string) => CanvasImageSource | undefined;
  /** A playing clip with a frame to show, or why there is none. */
  clip: (src: string) => HTMLVideoElement | "loading" | "missing";
  test: boolean;
};
const colorOf = (layout: Layout, i: number) =>
  layout.deckColors[i % layout.deckColors.length];

const ink = "#f4f7fb",
  soft = "#c3cfdc",
  dim = "#7f8b99",
  dark = "#05080c";
const MIN = 29;
const face = (px: number, weight = 600) =>
  `${weight} ${Math.round(px)}px "Segoe UI", system-ui, sans-serif`;

/** Truncate with an ellipsis; no marquees. */
function fit(ctx: Ctx, text: string, max: number) {
  if (ctx.measureText(text).width <= max) return text;
  let lo = 0,
    hi = text.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (ctx.measureText(text.slice(0, mid).trimEnd() + "…").width <= max)
      lo = mid;
    else hi = mid - 1;
  }
  return lo ? text.slice(0, lo).trimEnd() + "…" : "";
}
/** Largest size from `px` down to `floor` that fits, then truncate. */
function label(
  ctx: Ctx,
  text: string,
  x: number,
  y: number,
  max: number,
  px: number,
  color: string,
  floor = MIN,
  weight = 600,
) {
  let size = px;
  ctx.font = face(size, weight);
  const wide = ctx.measureText(text).width;
  if (wide > max) {
    size = Math.max(floor, (px * max) / wide);
    ctx.font = face(size, weight);
  }
  ctx.fillStyle = color;
  ctx.fillText(fit(ctx, text, max), x, y);
  return size;
}
function pill(ctx: Ctx, x: number, y: number, h: number, r: number) {
  ctx.beginPath();
  ctx.roundRect(x, y, h, r, Math.min(r / 2, 12));
  ctx.fill();
}

const painters = new Map<string, { canvas: OffscreenCanvas; p: Painter }>();
const silent = new Uint8Array();
/** A scrolling strip `beats` long with a thick white playhead at its centre. */
function wave(
  ctx: Ctx,
  key: string,
  d: DeckView,
  s: Scene,
  x: number,
  y: number,
  w: number,
  h: number,
  beats: number,
  color: string,
) {
  w = Math.floor(w);
  h = Math.floor(h);
  if (w < 8 || h < 8) return;
  let slot = painters.get(key);
  if (!slot) {
    const canvas = new OffscreenCanvas(w, h);
    slot = { canvas, p: new Painter(canvas) };
    painters.set(key, slot);
  }
  const beat = d.beat > 0 ? d.beat : 48000 / 2;
  const lane: Lane = {
    side: d.index,
    id: d.id,
    rev: d.rev,
    length: d.length,
    pos: d.pos,
    fixed: false,
    w,
    h,
    scale: 1,
    text: 1,
    beat,
    span: beat * beats,
    grid: d.grid,
    color,
    cue: d.cue,
    markers: false,
    longBars: false,
    barOffset: 0,
    phraseOffset: 0,
    points: [],
    ruler: false,
    waveColor: "3band",
    fitQuiet: true,
    loop_in: d.loop_in,
    loop_out: d.loop_out,
    overview: false,
  };
  slot.p.setup(lane, d.bins ?? silent);
  slot.p.draw(s.frame, s.t);
  ctx.fillStyle = "#0b1118";
  ctx.fillRect(x, y, w, h);
  ctx.drawImage(slot.canvas, x, y, w, h);
  // Dark keylines keep the playhead apart from bright music.
  const bar = Math.max(6, Math.round(w / 160));
  ctx.fillStyle = dark;
  ctx.fillRect(x + w / 2 - bar / 2 - 3, y, bar + 6, h);
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(x + w / 2 - bar / 2, y, bar, h);
}

function ring(
  ctx: Ctx,
  d: DeckView | undefined,
  cx: number,
  cy: number,
  r: number,
  color: string,
  number: number,
) {
  const band = Math.max(8, r * 0.18);
  if (d && d.glow > 0.01) {
    ctx.save();
    ctx.globalAlpha = 0.25 + 0.6 * d.glow;
    ctx.shadowColor = color;
    ctx.shadowBlur = r * 0.35;
    ctx.strokeStyle = color;
    ctx.lineWidth = band * 0.6;
    ctx.beginPath();
    ctx.arc(cx, cy, r - band * 0.3, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }
  ctx.lineWidth = band;
  ctx.strokeStyle = "#202a35";
  ctx.beginPath();
  ctx.arc(cx, cy, r - band / 2, 0, Math.PI * 2);
  ctx.stroke();
  ctx.globalAlpha = d?.id ? 0.55 + 0.45 * (d.glow ?? 0) : 0.3;
  ctx.strokeStyle = color;
  ctx.stroke();
  ctx.globalAlpha = 1;
  const inner = r - band - Math.max(4, r * 0.05);
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, inner, 0, Math.PI * 2);
  ctx.clip();
  ctx.fillStyle = "#121a23";
  ctx.fillRect(cx - inner, cy - inner, inner * 2, inner * 2);
  if (d?.cover)
    ctx.drawImage(d.cover, cx - inner, cy - inner, inner * 2, inner * 2);
  else {
    ctx.fillStyle = soft;
    ctx.font = face(Math.max(MIN, inner * 0.9), 700);
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(String(number), cx, cy + inner * 0.05);
    ctx.textAlign = "left";
  }
  ctx.restore();
  if (!d?.id) return;
  // A platter at 33 1/3 rpm: one turn every 1.8 seconds of track time.
  const turns = d.pos / 48000 / 1.8;
  const a = (turns % 1) * Math.PI * 2 - Math.PI / 2;
  // One thick white segment of the ring, 30 degrees, with dark edges, so it
  // still reads after a quarter-size downscale.
  const arc = (spread: number, color: string) => {
    ctx.lineWidth = band + 4;
    ctx.strokeStyle = color;
    ctx.beginPath();
    ctx.arc(cx, cy, r - band / 2, a - spread, a + spread);
    ctx.stroke();
  };
  arc(0.3, dark);
  arc(0.26, "#ffffff");
}

type State = { text: string; fill: string; ink: string };
function state(d: DeckView, color: string): State | undefined {
  if (!d.id || !d.length) return;
  if (d.playing)
    return d.level > 0.02
      ? { text: "AIR", fill: color, ink: dark }
      : { text: "PLAY", fill: "#3a4654", ink };
  if (Math.abs(d.pos - d.cue) < 4800)
    return { text: "CUE", fill: "#ffd060", ink: dark };
  return { text: "STOP", fill: "#3a4654", ink };
}
function visible(d: DeckView, zone: Zone) {
  return (
    !d.privateTrack &&
    zone.titles !== "never" &&
    (zone.titles === "always" || d.heard)
  );
}
function title(d: DeckView, zone: Zone) {
  if (!d.id) return { text: "No track", color: dim };
  if (zone.titles === "never" || (zone.titles === "audible" && !d.heard))
    return { text: "Up next", color: dim };
  if (d.privateTrack || !d.title) return { text: "ID", color: ink };
  return { text: d.title, color: ink };
}

function deck(
  ctx: Ctx,
  zone: Zone,
  s: Scene,
  w: number,
  h: number,
  layout: Layout,
) {
  const ref = zone.deck;
  const d = s.deck(zone);
  const index = d?.index ?? (typeof ref === "number" ? ref : 0);
  const color = colorOf(layout, index);
  const band = Math.max(8, Math.round(h * 0.04));
  const pad = Math.max(8, Math.round(h * 0.04));
  ctx.fillStyle = "#0b1118";
  ctx.fillRect(0, 0, w, h);
  ctx.textBaseline = "alphabetic";
  if (!d) {
    // Deck beyond the deck count: a dim card, never an empty hole.
    ctx.globalAlpha = 0.35;
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, w, band);
    ctx.globalAlpha = 1;
    ctx.textBaseline = "middle";
    label(
      ctx,
      "DECK " + (index + 1),
      pad,
      h / 2,
      w - pad * 2,
      Math.max(MIN, h * 0.16),
      dim,
    );
    return;
  }
  if (h < 150 || w < 240) return drawPlayer(ctx, d, color, w, h);
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, w, band);
  const top = band + pad,
    H = h - top - pad;
  const st = state(d, color);
  const name = title(d, zone);
  const bpm = d.id && d.bpm > 0 ? String(Math.round(d.bpm)) : "--";
  const wide = w >= 1.6 * h;
  const S = Math.floor(wide ? H : Math.min(H * 0.55, w * 0.5));
  ring(
    ctx,
    visible(d, zone) ? d : { ...d, cover: undefined },
    pad + S / 2,
    top + S / 2,
    S / 2,
    color,
    index + 1,
  );
  const x0 = pad + S + pad * 1.5,
    cw = w - x0 - pad;
  if (wide) {
    const fb = Math.max(MIN, H * 0.27),
      ft = Math.max(MIN, H * 0.17),
      fp = Math.max(MIN, H * 0.14);
    let y = top + fb * 0.8;
    const used = label(ctx, bpm, x0, y, cw * 0.6, fb, "#ffffff", MIN, 700);
    ctx.font = face(used, 700);
    const bw = ctx.measureText(bpm).width;
    if (d.key)
      label(ctx, d.key, x0 + bw + pad, y, cw - bw - pad, fb * 0.72, soft);
    y += pad + ft;
    label(ctx, name.text, x0, y, cw, ft, name.color);
    y += pad;
    const ph = fp + 12;
    let px = x0;
    if (st) {
      ctx.font = face(fp, 700);
      const pw = ctx.measureText(st.text).width + 24;
      ctx.fillStyle = st.fill;
      pill(ctx, x0, y, pw, ph);
      ctx.fillStyle = st.ink;
      ctx.textBaseline = "middle";
      ctx.fillText(st.text, x0 + 12, y + ph / 2 + 1);
      ctx.textBaseline = "alphabetic";
      px += pw + pad;
    }
    progress(ctx, d, color, px, y + ph / 2 - 8, x0 + cw - px, 16);
    y += ph + pad;
    if (d.id)
      wave(ctx, zone.id, d, s, x0, y, cw, top + H - y, zone.beats, color);
  } else {
    const fb = Math.min(Math.max(MIN, H * 0.22), S * 0.42),
      fk = Math.max(MIN, fb * 0.72),
      fp = MIN,
      ft = Math.max(MIN, H * 0.12);
    let y = top + fb * 0.8;
    label(ctx, bpm, x0, y, cw, fb, "#ffffff", MIN, 700);
    y += pad * 0.5 + fk * 0.9;
    if (d.key) label(ctx, d.key, x0, y, cw, fk, soft);
    if (st) {
      ctx.font = face(fp, 700);
      const pw = Math.min(cw, ctx.measureText(st.text).width + 20),
        ph = fp + 10;
      const py = top + S - ph;
      ctx.fillStyle = st.fill;
      pill(ctx, x0, py, pw, ph);
      ctx.fillStyle = st.ink;
      ctx.textBaseline = "middle";
      ctx.fillText(fit(ctx, st.text, pw - 12), x0 + 10, py + ph / 2 + 1);
      ctx.textBaseline = "alphabetic";
    }
    y = top + S + pad + ft * 0.8;
    label(ctx, name.text, pad, y, w - pad * 2, ft, name.color);
    y += ft * 0.2 + pad;
    progress(ctx, d, color, pad, y, w - pad * 2, 12);
    y += 12 + pad;
    if (d.id)
      wave(
        ctx,
        zone.id,
        d,
        s,
        pad,
        y,
        w - pad * 2,
        top + H - y,
        zone.beats,
        color,
      );
  }
}
function progress(
  ctx: Ctx,
  d: DeckView,
  color: string,
  x: number,
  y: number,
  w: number,
  h: number,
) {
  if (w < 12) return;
  ctx.fillStyle = "#26313d";
  ctx.fillRect(x, y, w, h);
  if (!d.length) return;
  ctx.fillStyle = color;
  ctx.fillRect(x, y, (w * Math.min(d.pos, d.length)) / d.length, h);
}

function centred(
  ctx: Ctx,
  text: string,
  w: number,
  h: number,
  px: number,
  color: string,
  floor = MIN,
) {
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  let size = px;
  ctx.font = face(size);
  const wide = ctx.measureText(text).width;
  if (wide > w * 0.92)
    size = Math.max(floor, Math.floor((size * w * 0.9) / wide));
  ctx.font = face(size);
  ctx.fillStyle = color;
  ctx.fillText(fit(ctx, text, w * 0.92), w / 2, h / 2);
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
}
function placeholder(ctx: Ctx, zone: Zone, w: number, h: number) {
  ctx.fillStyle = "#0c1218";
  ctx.fillRect(0, 0, w, h);
  ctx.strokeStyle = "#2b3644";
  ctx.lineWidth = 6;
  ctx.strokeRect(3, 3, w - 6, h - 6);
  const px = Math.max(MIN, Math.min(h / 4, 64));
  const two = h >= px * 2.6;
  ctx.translate(0, two ? -px * 0.45 : 0);
  centred(ctx, zone.content.toUpperCase(), w, h, px, soft, 16);
  if (two) {
    ctx.translate(0, px * 1.05);
    centred(ctx, "later", w, h, MIN, dim, 16);
    ctx.translate(0, -px * 1.05);
  }
  ctx.translate(0, two ? px * 0.45 : 0);
}
function testCard(ctx: Ctx, zone: Zone, index: number, w: number, h: number) {
  ctx.fillStyle = `hsl(${(index * 67) % 360} 55% 28%)`;
  ctx.fillRect(0, 0, w, h);
  const edge = Math.max(6, Math.min(w, h) * 0.04);
  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = edge;
  ctx.strokeRect(edge / 2, edge / 2, w - edge, h - edge);
  // Top-left corner block and an up arrow show rotation and flips in-world.
  const c = Math.max(16, Math.min(w, h) * 0.16);
  ctx.fillStyle = "#ffd060";
  ctx.fillRect(edge, edge, c, c);
  ctx.fillStyle = "#ffffff";
  ctx.beginPath();
  ctx.moveTo(w / 2, edge * 2);
  ctx.lineTo(w / 2 + c * 0.6, edge * 2 + c * 0.7);
  ctx.lineTo(w / 2 - c * 0.6, edge * 2 + c * 0.7);
  ctx.fill();
  const px = Math.max(16, Math.min(h / 6, 56));
  // Short zones keep the id and the orientation line only.
  const lines = [
    zone.id,
    `rot ${zone.rotate}° · flip ${zone.flip || "none"}`,
    `${Math.round(zone.lw)}×${Math.round(zone.lh)} · ${zone.content}`,
  ].slice(0, h >= px * 4 ? 3 : h >= px * 2.6 ? 2 : 1);
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  lines.forEach((text, i) => {
    const size = i ? px * 0.6 : px;
    ctx.font = face(Math.max(14, size), i ? 600 : 700);
    const wide = ctx.measureText(text).width;
    if (wide > w * 0.9)
      ctx.font = face(Math.max(12, (size * w * 0.9) / wide), i ? 600 : 700);
    ctx.fillStyle = "#ffffff";
    ctx.fillText(
      fit(ctx, text, w * 0.92),
      w / 2,
      h / 2 + (i - (lines.length - 1) / 2) * px * 0.95,
    );
  });
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
}

export function drawScene(ctx: Ctx, layout: Layout, s: Scene) {
  const scale = ctx.canvas.width / layout.w;
  ctx.setTransform(scale, 0, 0, ctx.canvas.height / layout.h, 0, 0);
  ctx.globalAlpha = 1;
  ctx.fillStyle = layout.background;
  ctx.fillRect(0, 0, layout.w, layout.h);
  layout.zones.forEach((zone, i) => {
    ctx.save();
    // A turned surface cannot paint into neighbouring packed UVs or gutters.
    ctx.beginPath();
    ctx.rect(zone.x, zone.y, zone.w, zone.h);
    ctx.clip();
    ctx.translate(zone.x + zone.w / 2, zone.y + zone.h / 2);
    ctx.rotate((zone.rotate * Math.PI) / 180);
    ctx.scale(
      zone.flip.includes("h") ? -1 : 1,
      zone.flip.includes("v") ? -1 : 1,
    );
    ctx.translate(-zone.lw / 2, -zone.lh / 2);
    ctx.beginPath();
    ctx.rect(0, 0, zone.lw, zone.lh);
    ctx.clip();
    if (s.test && zone.id !== "dmx") testCard(ctx, zone, i, zone.lw, zone.lh);
    else {
      // The inset is a dark gutter between neighbouring surfaces.
      ctx.fillStyle = "#000000";
      if (
        !zone.overlay &&
        zone.blend === "normal" &&
        !zone.mask &&
        zone.opacity === 1 &&
        (zone.opacityBand === "off" || zone.opacityDepth === 0) &&
        zone.inset > 0
      )
        ctx.fillRect(0, 0, zone.lw, zone.lh);
      const g = zone.inset,
        w = zone.lw - g * 2,
        h = zone.lh - g * 2;
      ctx.translate(g, g);
      ctx.beginPath();
      ctx.rect(0, 0, w, h);
      ctx.clip();
      composite(
        ctx,
        zone,
        w,
        h,
        music,
        zone.mask.endsWith(".webm")
          ? videoMatte(
              s.clip(zone.mask),
              zone.invertMask,
              zone.maskFeather,
              zone.maskBias,
              s.performance ? Math.max(1, Math.ceil(w * scale)) : undefined,
              s.performance ? Math.max(1, Math.ceil(h * scale)) : undefined,
            )
          : zone.mask
            ? s.image(zone.mask)
            : undefined,
        (layer) =>
          content(
            layer,
            zone,
            zone.content === "chrome" ? { ...s, background: ctx.canvas } : s,
            w,
            h,
            layout,
          ),
        scale,
      );
    }
    ctx.restore();
  });
}
// Track identity follows the same reveal rules on the booth and the laptop.
function trackCard(
  ctx: Ctx,
  zone: Zone,
  s: Scene,
  d: DeckView | undefined,
  index: number,
  w: number,
  h: number,
  layout: Layout,
  laptop: boolean,
) {
  ctx.save();
  const loaded = !!d?.length && !!d.id;
  const show = loaded && visible(d, zone);
  const color = loaded ? colorOf(layout, index) : dim;
  const pad = Math.max(3, Math.round(h * 0.07));
  const art = Math.min(h - 2 * pad, w * (laptop ? 0.15 : 0.32));
  const x = art + 2 * pad,
    right = w - pad;
  const textWidth = (laptop ? w * 0.62 : w) - x - pad;
  const textHeight = laptop ? h : art + 2 * pad;
  ctx.fillStyle = "#0b1118";
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = "#202936";
  ctx.fillRect(pad, pad, art, art);
  if (show && d.cover) ctx.drawImage(d.cover, pad, pad, art, art);
  else {
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillStyle = color;
    ctx.font = face(art * 0.52, 700);
    ctx.fillText(String(index + 1), pad + art / 2, pad + art / 2);
  }
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  const sz = Math.min(laptop ? 21 : 19, h * 0.26);
  label(
    ctx,
    loaded ? title(d, zone).text : "Empty",
    x,
    textHeight * 0.22,
    textWidth,
    sz,
    ink,
    sz * 0.8,
    700,
  );
  if (loaded) {
    const line = show && d.artist ? d.artist : "";
    label(
      ctx,
      line,
      x,
      textHeight * 0.49,
      textWidth,
      sz * 0.84,
      soft,
      sz * 0.68,
    );
    const name = show && d.loadedBy ? "DJ " + d.loadedBy : "";
    const tempo = d.bpm > 0 ? Math.round(d.bpm) + " BPM" : "";
    label(
      ctx,
      "D" + (index + 1) + "  " + (name || tempo),
      x,
      textHeight * 0.76,
      textWidth,
      sz * 0.85,
      color,
      sz * 0.7,
      700,
    );
    if (laptop)
      wave(
        ctx,
        zone.id + "-card-" + index,
        d,
        s,
        w * 0.62,
        pad,
        right - w * 0.62,
        h - 2 * pad,
        12,
        color,
      );
    else
      wave(
        ctx,
        zone.id + "-card",
        d,
        s,
        pad,
        art + 2 * pad,
        w - 2 * pad,
        h - art - 3 * pad,
        8,
        color,
      );
  }
  ctx.restore();
}

function content(
  ctx: Ctx,
  zone: Zone,
  s: Scene,
  w: number,
  h: number,
  layout: Layout,
) {
  if (zone.display === "track" && zone.content === "deck") {
    const d = s.deck(zone);
    if (zone.overlay && (!d?.id || !visible(d, zone))) return;
    return trackCard(
      ctx,
      zone,
      s,
      d,
      d?.index ?? (typeof zone.deck === "number" ? zone.deck : 0),
      w,
      h,
      layout,
      false,
    );
  }
  if (zone.display === "track" && zone.content === "mirror") {
    const count = Math.max(1, s.count),
      row = h / count;
    for (let i = 0; i < count; i++) {
      ctx.save();
      ctx.translate(0, i * row);
      trackCard(
        ctx,
        zone,
        s,
        s.deck({ ...zone, deck: i }),
        i,
        w,
        row - 1,
        layout,
        true,
      );
      ctx.restore();
    }
    return;
  }
  switch (zone.content) {
    case "badge":
      return badge(ctx, w, h, music.energy, music.bass, s.t, music.pulse);
    case "chrome": {
      if (!s.chrome) return;
      const logo = s.chrome(s.background ?? ctx.canvas, s.t, music.energy);
      const scale = Math.min(w / logo.width, h / logo.height);
      return ctx.drawImage(
        logo,
        (w - logo.width * scale) / 2,
        (h - logo.height * scale) / 2,
        logo.width * scale,
        logo.height * scale,
      );
    }
    case "window": {
      ctx.fillStyle = "#080d14";
      ctx.fillRect(0, 0, w, h);
      const image = s.windowFrame;
      if (!image)
        return centred(
          ctx,
          "Selecta window",
          w,
          h,
          Math.max(MIN, h / 12),
          soft,
          16,
        );
      const scale = Math.min(w / image.width, h / image.height);
      const width = scale * image.width,
        height = scale * image.height;
      return ctx.drawImage(
        image,
        (w - width) / 2,
        (h - height) / 2,
        width,
        height,
      );
    }
    case "shader": {
      // Neighbouring screens can each show their part of one wide picture.
      const size = s.performance ? 0.5 : ctx.canvas.width / layout.w;
      const wide = w * zone.parts;
      const made = shaderPicture(
        ...([zone.scene, wide * size, h * size, s.t, music] as const),
        zone.intensity,
      );
      if (!made)
        return zone.id.startsWith("ring-")
          ? drawBand(ctx, zone, w, h, layout)
          : performanceView(ctx, zone, s, w, h, layout);
      if (wide > h * 6) {
        // Each part of a long strip wears the middle of the picture. Mirroring
        // would hide the joins, but it would also turn the logo round.
        const band = (made.w * h) / w;
        return ctx.drawImage(
          made.canvas,
          ...([0, made.y + (made.h - band) / 2, made.w, band] as const),
          ...([0, 0, w, h] as const),
        );
      }
      const cut = made.w / zone.parts;
      return ctx.drawImage(
        made.canvas,
        ...([zone.part * cut, made.y, cut, made.h, 0, 0, w, h] as const),
      );
    }
    case "show":
    case "mirror":
    case "spectrum":
    case "wash":
      return performanceView(ctx, zone, s, w, h, layout);
    case "deck":
      return deck(ctx, zone, s, w, h, layout);
    case "waveform": {
      const d = s.deck(zone);
      if (zone.overlay && !d?.id) return;
      ctx.fillStyle = "#0b1118";
      ctx.fillRect(0, 0, w, h);
      if (!d) return centred(ctx, "No deck", w, h, Math.max(MIN, h / 5), dim);
      const color = colorOf(layout, d.index);
      if (zone.scroll === "left")
        return wave(ctx, zone.id, d, s, 0, 0, w, h, zone.beats, color);
      // Upright zone, music moving down: the future enters at the top.
      ctx.translate(0, h);
      ctx.rotate(-Math.PI / 2);
      return wave(ctx, zone.id, d, s, 0, 0, h, w, zone.beats, color);
    }
    case "ring":
      return drawBand(ctx, zone, w, h, layout);
    case "clip": {
      const v = s.clip(zone.src);
      ctx.fillStyle = "#0b1118";
      ctx.fillRect(0, 0, w, h);
      const frame = typeof v === "string" ? undefined : clipFrame(v, s.t);
      if (s.performance && typeof v !== "string") {
        const key = copiedFrame(v);
        if (key !== undefined) s.performance.picture(v, key, s.t);
      }
      if (!frame)
        return centred(
          ctx,
          v === "missing" ? `put ${zone.src} in Stage/media` : zone.src,
          w,
          h,
          Math.max(MIN, h / 10),
          v === "missing" ? soft : dim,
          16,
        );
      return drawMedia(
        ctx,
        frame,
        mediaRect(zone, layout.zones, frame.width, frame.height),
        zone,
        music,
        s.t,
      );
    }
    case "blank":
      if (zone.color === "transparent") return ctx.clearRect(0, 0, w, h);
      ctx.fillStyle = zone.color;
      return ctx.fillRect(0, 0, w, h);
    case "text":
      ctx.fillStyle = "#0b1118";
      ctx.fillRect(0, 0, w, h);
      return centred(
        ctx,
        zone.text,
        w,
        h,
        Math.max(MIN, h * 0.5),
        ink,
        Math.max(MIN, h / 6 / 0.7),
      );
    case "image": {
      const img = s.image(zone.src);
      if (zone.overlay && !img) return;
      if (!zone.overlay) {
        ctx.fillStyle = "#0b1118";
        ctx.fillRect(0, 0, w, h);
      }
      if (!img)
        return centred(ctx, zone.src, w, h, Math.max(MIN, h / 6), dim, 16);
      const iw = (img as HTMLImageElement).width || w,
        ih = (img as HTMLImageElement).height || h;
      return drawMedia(
        ctx,
        img,
        mediaRect(zone, layout.zones, iw, ih),
        zone,
        music,
        s.t,
      );
    }
    default:
      return placeholder(ctx, zone, w, h);
  }
}

/** Shown instead of the layout while the app is not answering. */
export function standby(
  ctx: Ctx,
  w: number,
  h: number,
  t: number,
  audience = false,
) {
  ctx.resetTransform();
  ctx.fillStyle = "#05080c";
  ctx.fillRect(0, 0, w, h);
  // Keep diagnostics and the last track off the venue screens on disconnect.
  if (audience) {
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, w, h);
    return;
  }
  // A slow breath, never below 60 % brightness.
  const k = 0.8 + 0.2 * Math.sin(t / 900);
  ctx.globalAlpha = k;
  centred(ctx, "STAGE STANDBY", w, h * 0.85, 72, ink);
  ctx.globalAlpha = 1;
  ctx.translate(0, h * 0.12);
  centred(ctx, "Waiting for Selecta", w, h, 36, soft);
  ctx.resetTransform();
}
export function problem(
  ctx: Ctx,
  w: number,
  h: number,
  heading: string,
  text: string,
) {
  ctx.resetTransform();
  ctx.fillStyle = "#05080c";
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = "#ffd060";
  ctx.fillRect(48, 48, 12, h - 96);
  ctx.font = face(48, 700);
  ctx.fillStyle = ink;
  ctx.textBaseline = "top";
  ctx.fillText(heading, 84, 56);
  ctx.font = face(MIN);
  text
    .split("\n")
    .slice(0, 14)
    .forEach((line, i) =>
      ctx.fillText(fit(ctx, line, w - 140), 84, 130 + i * 38),
    );
  ctx.textBaseline = "alphabetic";
}

// Use the same clock and channel colours for every surface in the room.
function performanceView(
  ctx: Ctx,
  z: Zone,
  s: Scene,
  w: number,
  h: number,
  layout: Layout,
) {
  const lead = music.decks[music.lead],
    v = lead?.v;
  const accent = colorOf(layout, Math.max(0, music.lead));
  const mirror = z.content === "mirror";
  const split = mirror && z.split === "dj|vj";
  const width = split ? w / 2 : w;
  if (mirror && z.split !== "vj") {
    ctx.fillStyle = dark;
    ctx.fillRect(0, 0, width, h);
    ctx.globalAlpha = 0.45 + 0.55 * music.brightness;
    const row = h / Math.max(1, music.count);
    music.decks.forEach(({ v: d }, i) => {
      const color = colorOf(layout, i);
      ctx.fillStyle = d?.playing ? color : dim;
      ctx.font = face(Math.min(28, row * 0.4), 700);
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillText(String(i + 1), 8, (i + 0.5) * row);
      if (d?.id)
        wave(
          ctx,
          z.id + "-deck" + i,
          d,
          s,
          36,
          i * row + 4,
          width - 42,
          row - 8,
          12,
          color,
        );
    });
    ctx.globalAlpha = 1;
    if (!split) return;
    ctx.translate(width, 0);
  }
  if (z.content === "wash" || z.content === "spectrum") {
    ctx.fillStyle = accent;
    if (z.content === "wash") {
      ctx.globalAlpha =
        0.14 +
        0.86 *
          (z.band === "all"
            ? music.energy
            : music[z.band === "low" ? "bass" : z.band]);
      ctx.fillRect(0, 0, w, h);
    } else
      for (let i = 0; i < z.bands; i++) {
        const height = h * music.spectrum[Math.floor((i * 30) / z.bands)];
        ctx.fillRect(
          (i * w) / z.bands,
          h - height,
          (w / z.bands) * 0.8,
          height,
        );
      }
    return;
  }
  fabric(ctx, s.t, width, h, mirror ? "mirror" : z.style, z.variant);
  if (
    mirror ||
    z.style === "pillar" ||
    !v ||
    !music.playing ||
    !v.heard ||
    v.privateTrack ||
    !v.title ||
    z.titles === "never"
  )
    return;
  const a = music.announce;
  if (a.id !== v.id || a.age >= 12) return;
  const alpha = Math.min(1, a.age / 1.4, (12 - a.age) / 2.5);
  const front = z.style === "front";
  ctx.globalAlpha = alpha;
  const inset = w * 0.055;
  const shade = ctx.createLinearGradient(0, 0, 0, h);
  shade.addColorStop(front ? 0 : 0.69, "#02030b00");
  shade.addColorStop(1, "#02030bda");
  ctx.fillStyle = shade;
  ctx.fillRect(0, 0, w, h);
  if (front) {
    ctx.fillStyle = "#03031373";
    ctx.fillRect(0, 0, w, h);
    ctx.translate(w * 0.045, 0);
    centred(ctx, v.title, w * 0.91, h, h * 0.27, ink, 42);
  } else {
    ctx.textAlign = "left";
    ctx.textBaseline = "alphabetic";
    label(
      ctx,
      v.title,
      inset,
      h * 0.89,
      w - 2 * inset,
      h * 0.065,
      ink,
      32,
      600,
    );
  }
}
