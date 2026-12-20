// Draws stage zones onto one 2D canvas. Everything here must survive a
// 720p stream: near-white on near-black for anything read, colour only on
// large fills, no line thinner than 6 px, text never under 29 px (20 px caps).
import { music } from "./stage-music";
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
  playing: boolean;
  privateTrack: boolean;
  /** Audible at some point since it loaded. */
  heard: boolean;
  /** Halo, smoothed 0..1 with a slow release. */
  glow: number;
  /** Post-fader level, smoothed (attack ~60 ms, release ~350 ms). */
  level: number;
  bins?: Uint8Array;
  cover?: CanvasImageSource;
  loop_in: number;
  loop_out: number;
};
export type Scene = {
  frame?: Anchor;
  t: number;
  /** Decks the app reports; zones past this draw a placeholder. */
  count: number;
  deck: (zone: Zone) => DeckView | undefined;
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
    drop: 0,
    markers: false,
    longBars: false,
    barOffset: 0,
    phraseOffset: 0,
    points: [],
    ruler: false,
    frequency: false,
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
  if (h < 150 || w < 240) return small(ctx, d, color, w, h);
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, w, band);
  const top = band + pad,
    H = h - top - pad;
  const st = state(d, color);
  const name = title(d, zone);
  const bpm = d.id && d.bpm > 0 ? String(Math.round(d.bpm)) : "--";
  const wide = w >= 1.6 * h;
  const S = Math.floor(wide ? H : Math.min(H * 0.55, w * 0.5));
  ring(ctx, d, pad + S / 2, top + S / 2, S / 2, color, index + 1);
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
/**
 * CDJ-screen size (Orbit's are 212x116, point-sampled): deck colour, a big
 * BPM, a state block and a thick progress bar. No platter, art or title.
 */
function small(ctx: Ctx, d: DeckView, color: string, w: number, h: number) {
  const band = Math.max(8, Math.round(w * 0.05)),
    pad = 6,
    bar = Math.max(14, Math.round(h * 0.2));
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, band, h);
  const x0 = band + pad,
    cw = w - x0 - pad,
    top = h - bar - pad * 2;
  const st = state(d, color);
  let right = x0 + cw;
  if (st) {
    ctx.font = face(MIN, 700);
    const bw = Math.min(cw * 0.5, ctx.measureText(st.text).width + 12);
    right -= bw;
    ctx.fillStyle = st.fill;
    ctx.fillRect(right, pad, bw, top);
    ctx.fillStyle = st.ink;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(fit(ctx, st.text, bw - 4), right + bw / 2, pad + top / 2 + 1);
    ctx.textAlign = "left";
    right -= pad;
  }
  const bpm = d.id && d.bpm > 0 ? String(Math.round(d.bpm)) : "--";
  ctx.textBaseline = "middle";
  // A narrow state badge must never turn a three-digit tempo into "1…".
  ctx.fillStyle = ink;
  ctx.font = face(top * 0.86, 700);
  ctx.fillText(bpm, x0, pad + top / 2 + 2, right - x0);
  ctx.textBaseline = "alphabetic";
  progress(ctx, d, color, x0, h - bar - pad, cw, bar);
}
/**
 * One logical strip drawn across `parts` zones of equal size, so a strip cut
 * into rows (Orbit's ring A then B) reads as one band. Until the audio wash
 * arrives: the loudest deck's colour flowing one stripe per beat, as bright
 * as its level, never below a floor.
 */
function strip(
  ctx: Ctx,
  zone: Zone,
  s: Scene,
  w: number,
  h: number,
  layout: Layout,
) {
  ctx.fillStyle = "#0b1118";
  ctx.fillRect(0, 0, w, h);
  const d = s.deck(zone);
  if (!d?.id) return;
  const total = w * zone.parts,
    stripes = 16,
    pitch = total / stripes;
  const beats = d.beat > 0 ? (d.pos - d.grid) / d.beat : 0;
  const shift = (((beats % 1) + 1) % 1) * pitch - zone.part * w;
  ctx.globalAlpha = 0.3 + 0.7 * Math.min(1, d.level * 1.6);
  ctx.fillStyle = colorOf(layout, d.index);
  for (let i = -1; i <= stripes; i++) {
    const x = i * pitch + shift;
    if (x > w || x + pitch < 0) continue;
    ctx.beginPath();
    ctx.moveTo(x, h);
    ctx.lineTo(x + pitch * 0.45, h);
    ctx.lineTo(x + pitch * 0.45 + h * 0.6, 0);
    ctx.lineTo(x + h * 0.6, 0);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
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
  ctx.resetTransform();
  ctx.globalAlpha = 1;
  ctx.fillStyle = layout.background;
  ctx.fillRect(0, 0, layout.w, layout.h);
  layout.zones.forEach((zone, i) => {
    ctx.save();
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
    if (s.test) testCard(ctx, zone, i, zone.lw, zone.lh);
    else {
      // The inset is a dark gutter between neighbouring surfaces.
      ctx.fillStyle = "#000000";
      ctx.fillRect(0, 0, zone.lw, zone.lh);
      const g = zone.inset,
        w = zone.lw - g * 2,
        h = zone.lh - g * 2;
      ctx.translate(g, g);
      ctx.beginPath();
      ctx.rect(0, 0, w, h);
      ctx.clip();
      content(ctx, zone, s, w, h, layout);
    }
    ctx.restore();
  });
}
function content(
  ctx: Ctx,
  zone: Zone,
  s: Scene,
  w: number,
  h: number,
  layout: Layout,
) {
  switch (zone.content) {
    case "show":
    case "mirror":
    case "spectrum":
    case "wash":
      return performanceView(ctx, zone, s, w, h, layout);
    case "deck":
      return deck(ctx, zone, s, w, h, layout);
    case "waveform": {
      const d = s.deck(zone);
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
      return strip(ctx, zone, s, w, h, layout);
    case "clip": {
      const v = s.clip(zone.src);
      ctx.fillStyle = "#0b1118";
      ctx.fillRect(0, 0, w, h);
      if (typeof v === "string")
        return centred(
          ctx,
          v === "missing" ? `put ${zone.src} in Stage/media` : zone.src,
          w,
          h,
          Math.max(MIN, h / 10),
          v === "missing" ? soft : dim,
          16,
        );
      // Cover-fit: fill the zone, crop the overflow evenly.
      const k = Math.max(w / v.videoWidth, h / v.videoHeight);
      return ctx.drawImage(
        v,
        (w - v.videoWidth * k) / 2,
        (h - v.videoHeight * k) / 2,
        v.videoWidth * k,
        v.videoHeight * k,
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
      ctx.fillStyle = "#0b1118";
      ctx.fillRect(0, 0, w, h);
      if (!img)
        return centred(ctx, zone.src, w, h, Math.max(MIN, h / 6), dim, 16);
      const iw = (img as HTMLImageElement).width || w,
        ih = (img as HTMLImageElement).height || h;
      const k = Math.min(w / iw, h / ih);
      return ctx.drawImage(
        img,
        (w - iw * k) / 2,
        (h - ih * k) / 2,
        iw * k,
        ih * k,
      );
    }
    default:
      return placeholder(ctx, zone, w, h);
  }
}

/** Shown instead of the layout while the app is not answering. */
export function standby(ctx: Ctx, w: number, h: number, t: number) {
  ctx.resetTransform();
  ctx.fillStyle = "#05080c";
  ctx.fillRect(0, 0, w, h);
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
  const other = colorOf(
    layout,
    (Math.max(0, music.lead) + 1) % layout.deckColors.length,
  );
  const mirror = z.content === "mirror";
  const split = mirror && z.split === "dj|vj";
  const width = split ? w / 2 : w;
  if (mirror && z.split !== "vj") {
    ctx.fillStyle = dark;
    ctx.fillRect(0, 0, width, h);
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
    if (!split) return;
    ctx.translate(width, 0);
  }
  const pillar = z.style === "pillar";
  const time = ((lead?.beats ?? 0) * Math.PI) / 16 + (z.variant * Math.PI) / 2;
  const cx = width * 0.5,
    cy = h * 0.5;
  const field = ctx.createRadialGradient(cx, cy, 0, cx, cy, Math.hypot(cx, cy));
  field.addColorStop(0, accent);
  field.addColorStop(0.65, "#15132b");
  field.addColorStop(1, dark);
  ctx.fillStyle = dark;
  ctx.fillRect(0, 0, width, h);
  ctx.globalAlpha =
    z.content === "wash"
      ? Math.min(
          1,
          0.14 +
            (z.band === "all"
              ? music.energy
              : music[z.band === "low" ? "bass" : z.band]),
        )
      : music.field * 0.6;
  ctx.fillStyle = field;
  ctx.fillRect(0, 0, width, h);
  ctx.globalAlpha = 1;
  if (z.content === "wash") return;
  if (z.content !== "spectrum") {
    // Nested contours fold towards the centre during the build.
    ctx.save();
    ctx.translate(cx, cy);
    if (pillar) ctx.rotate(Math.PI / 2);
    const length = pillar ? h : width,
      span = pillar ? width : h;
    for (let k = 0; k < 20; k++) {
      const u = k / 19;
      ctx.beginPath();
      for (let j = 0; j <= 100; j++) {
        const x = j / 100;
        const twist =
          Math.sin(x * 5 + time + u * 1.9) * 0.26 +
          Math.sin(x * 10 - time * 1.3 + u) * 0.09;
        const y =
          (twist + (u - 0.5) * (0.38 + 0.22 * Math.cos(time + x * 7))) *
          (1 - music.tension * 0.42 + music.release * 0.38);
        ctx.lineTo((x - 0.5) * length, y * span);
      }
      ctx.globalAlpha = 0.12 + 0.55 * Math.sin(u * Math.PI);
      ctx.strokeStyle = k < 10 ? accent : other;
      ctx.lineWidth = Math.max(2, span * 0.006);
      ctx.stroke();
    }
    ctx.restore();
  }
  const step = width / z.bands;
  ctx.fillStyle = accent;
  for (let k = 0; k < z.bands; k++) {
    const energy = music.spectrum[Math.floor((k * 30) / z.bands)];
    const height = 4 + energy * h * (z.content === "spectrum" ? 0.95 : 0.2);
    ctx.fillRect(k * step, h - height, step * 0.72, height);
  }
  if (z.content === "spectrum") return;
  if (pillar || mirror) {
    ctx.strokeStyle = accent;
    ctx.lineWidth = 8;
    for (let k = 0; k < 3; k++) {
      ctx.globalAlpha = 0.8 - k * 0.2;
      ctx.beginPath();
      ctx.arc(
        cx,
        cy,
        Math.min(width, h) * (0.16 + k * 0.105 + music.pulse * 0.025),
        time + k,
        time + k + Math.PI * 1.65,
      );
      ctx.stroke();
    }
    return;
  }
  if (z.style === "simple") {
    const live = music.decks.filter((d) => d.on && d.audible > 0.1);
    const lane = Math.min(h * 0.115, (h * 0.36) / Math.max(1, live.length));
    live.forEach(({ v: d }, i) => {
      if (d)
        wave(
          ctx,
          z.id + d.index,
          d,
          s,
          width * 0.07,
          cy + (i - live.length / 2) * lane,
          width * 0.86,
          lane - 3,
          24,
          colorOf(layout, d.index),
        );
    });
  }
  const announce = music.announce.age < 8;
  const label = Number.isFinite(music.barsLeft)
    ? Math.ceil(music.barsLeft) + (music.barsLeft <= 1 ? " BAR" : " BARS")
    : v?.heard && z.titles !== "never"
      ? title(v, z).text
      : "SELECTA";
  ctx.save();
  ctx.translate(0, z.style === "simple" ? -h * 0.27 : 0);
  ctx.shadowColor = "#030509";
  ctx.shadowBlur = 14;
  centred(
    ctx,
    label,
    width,
    h,
    z.style === "front" ? h * 0.43 : h * (announce ? 0.12 : 0.075),
    ink,
  );
  ctx.restore();
}
