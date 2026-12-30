// Deck panels, track cards and waveform strips use the same scrolling painter.
import { cardInfo, headline } from "./stage-track-card";
import { drawPlayer } from "./stage-booth";
import { nowPlaying } from "./stage-now-playing";
import {
  centred,
  colorOf,
  dark,
  dim,
  face,
  fit,
  ink,
  label,
  MIN,
  pill,
  platterNumber,
  soft,
  type Ctx,
} from "./stage-canvas";
import type { DeckView, Scene } from "./stage-draw";
import type { Layout, Zone } from "./stage-layout";
import { DeckWave, waveBackdrop } from "./stage-wave";
import { inlineDecks, streamWave } from "./stage-stream-wave";

const painters = new Map<string, DeckWave>();
/** A scrolling strip `beats` long with a thick white playhead at its centre. */
export function wave(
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
  background = 1,
  playheadWidth?: number,
) {
  w = Math.floor(w);
  h = Math.floor(h);
  if (w < 8 || h < 8) return;
  let slot = painters.get(key);
  if (!slot) {
    slot = new DeckWave();
    painters.set(key, slot);
  }
  const canvas = slot.draw(d, s, w, h, beats, color);
  waveBackdrop(ctx, background, "#0b1118", x, y, w, h);
  ctx.drawImage(canvas, x, y, w, h);
  // Dark keylines keep the playhead apart from bright music.
  const bar = playheadWidth ?? Math.max(6, Math.round(w / 160));
  const keyline = Math.min(3, bar / 2);
  ctx.fillStyle = dark;
  ctx.fillRect(x + w / 2 - bar / 2 - keyline, y, bar + keyline * 2, h);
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
    platterNumber(ctx, number, cx, cy);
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
export function deckTitle(d: DeckView, zone: Zone) {
  if (!d.id) return { text: "No track", color: dim };
  if (zone.titles === "never" || (zone.titles === "audible" && !d.heard))
    return { text: "Up next", color: dim };
  if (d.privateTrack || !d.title) return { text: "ID", color: ink };
  return { text: d.title, color: ink };
}

function playingTracks(zone: Zone, s: Scene, layout: Layout) {
  const inline = zone.id === "Playing1" ? inlineDecks(layout, s) : [];
  const tracks: DeckView[] = [];
  const query = { ...zone };
  for (let i = 0; i < s.count; i++) {
    query.deck = i;
    const d = s.deck(query);
    if (
      d?.playing &&
      d.id &&
      d.length > 0 &&
      d.privateTrack === false &&
      !inline.some((track) => track.index === i) &&
      d.title?.trim() &&
      (zone.titles === "always" || (d.heard && d.onAir))
    )
      tracks.push(d);
  }
  return tracks;
}

export function drawDeck(
  ctx: Ctx,
  zone: Zone,
  s: Scene,
  w: number,
  h: number,
  layout: Layout,
) {
  if (zone.display === "playing") {
    if (zone.titles === "never") return;
    return nowPlaying(ctx, playingTracks(zone, s, layout), w, h, layout);
  }
  const ref = zone.deck;
  const d = s.deck(zone);
  const index = d?.index ?? (typeof ref === "number" ? ref : 0);
  if (zone.display === "track") {
    if (zone.overlay && (!d?.id || !visible(d, zone))) return;
    return trackCard(ctx, zone, s, d, index, w, h, layout, false);
  }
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
  if (h < 150 || w < 240)
    return drawPlayer(
      ctx,
      d,
      color,
      w,
      h,
      zone,
      visible(d, zone) ? d.title : undefined,
    );
  deckDetails(ctx, zone, s, d, index, color, w, h, band, pad);
}

function drawTitle(
  ctx: Ctx,
  zone: Zone,
  name: ReturnType<typeof deckTitle>,
  x: number,
  top: number,
  width: number,
  size: number,
  height: number,
) {
  const text = headline(
    ctx,
    name.text,
    width,
    zone.titleLines,
    Math.round(size),
    Math.max(12, height),
  );
  const step = text.size * 1.08;
  ctx.fillStyle = name.color;
  ctx.font = face(text.size, 750);
  ctx.textBaseline = "middle";
  for (const row of text.rows) {
    ctx.fillText(row, x, top + step / 2);
    top += step;
  }
  ctx.textBaseline = "alphabetic";
  return top;
}

function deckDetails(
  ctx: Ctx,
  zone: Zone,
  s: Scene,
  d: DeckView,
  index: number,
  color: string,
  w: number,
  h: number,
  band: number,
  pad: number,
) {
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, w, band);
  const top = band + pad,
    H = h - top - pad;
  const st = state(d, color);
  const name = deckTitle(d, zone);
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
      ft = Math.max(14, H * 0.14) * zone.titleScale,
      fp = Math.max(MIN, H * 0.14);
    let y = top + fb * 0.8;
    const used = label(ctx, bpm, x0, y, cw * 0.6, fb, "#ffffff", MIN, 700);
    ctx.font = face(used, 700);
    const bw = ctx.measureText(bpm).width;
    if (d.key)
      label(ctx, d.key, x0 + bw + pad, y, cw - bw - pad, fb * 0.72, soft);
    const ph = fp + 12;
    y =
      drawTitle(
        ctx,
        zone,
        name,
        x0,
        y + pad,
        cw,
        ft,
        top + H - y - ph - 3 * pad - 12,
      ) + pad;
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
    return;
  }

  const fb = Math.min(Math.max(MIN, H * 0.22), S * 0.42),
    fk = Math.max(MIN, fb * 0.72),
    fp = MIN,
    ft = Math.max(14, H * 0.105) * zone.titleScale;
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
  y =
    drawTitle(
      ctx,
      zone,
      name,
      pad,
      top + S + pad,
      w - 2 * pad,
      ft,
      H - S - 3 * pad - 24,
    ) + pad;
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
  ctx.fillRect(
    x,
    y,
    (w * Math.max(0, Math.min(d.pos, d.length))) / d.length,
    h,
  );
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
  const pad = Math.max(1, Math.round(h * 0.04));
  const area = laptop ? w * 0.64 : w;
  ctx.fillStyle = "#0b1118";
  ctx.fillRect(0, 0, w, h);
  const stripe = Math.max(1, Math.round(h * 0.035));
  const credit =
    show && d.multipleDjs ? d.loadedBy?.trim() || d.dj?.trim() || "" : "";
  cardInfo(
    ctx,
    zone,
    area,
    h - stripe,
    color,
    loaded ? deckTitle(d, zone).text : "Empty",
    show ? d.artist || "" : "",
    credit,
    show ? d.cover : undefined,
  );
  if (loaded) {
    progress(ctx, d, color, 0, h - stripe, w, stripe);
    if (laptop)
      wave(
        ctx,
        zone.id + "-card-" + index,
        d,
        s,
        area,
        pad,
        w - area - pad,
        h - 2 * pad,
        zone.beats,
        color,
        1,
        2,
      );
  }
  ctx.restore();
}

export function mirrorTracks(
  ctx: Ctx,
  zone: Zone,
  s: Scene,
  w: number,
  h: number,
  layout: Layout,
) {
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
}

export function drawWaveform(
  ctx: Ctx,
  zone: Zone,
  s: Scene,
  w: number,
  h: number,
  layout: Layout,
) {
  if (zone.waveStyle === "mix" || zone.waveStyle === "stream")
    return streamWave(ctx, zone, s, w, h, layout);
  const d = s.deck(zone);
  if (zone.overlay && !d?.id) return;
  const background = zone.waveBackground ?? 1;
  if (!d) {
    waveBackdrop(ctx, background, "#0b1118", 0, 0, w, h);
    return centred(ctx, "No deck", w, h, Math.max(MIN, h / 5), dim);
  }
  const color = colorOf(layout, d.index);
  if (zone.scroll === "left")
    return wave(ctx, zone.id, d, s, 0, 0, w, h, zone.beats, color, background);
  // Upright zone, music moving down: the future enters at the top.
  ctx.translate(0, h);
  ctx.rotate(-Math.PI / 2);
  return wave(ctx, zone.id, d, s, 0, 0, h, w, zone.beats, color, background);
}
