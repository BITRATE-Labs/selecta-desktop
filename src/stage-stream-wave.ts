import { dark, face, fit, ink, type Ctx } from "./stage-canvas";
import type { DeckView, Scene } from "./stage-draw";
import { defaultWaveBackground, type Layout, type Zone } from "./stage-layout";
import { deckInk, nowPlaying } from "./stage-now-playing";
import { DeckWave, waveBackdrop } from "./stage-wave";

// A draft and the two sides of a Take may all use the same layer id.
// Keep one scroll tile per visible row, released with its parsed layout.
type Caption = {
  name: string;
  font: string;
  width: number;
  title: string;
  end: number;
};
type Strip = { query: Zone; waves: DeckWave[]; captions: Caption[] };
const strips = new WeakMap<Zone, Strip>();

function publicWave(d?: DeckView): d is DeckView {
  return !!(
    d?.onAir &&
    d.heard &&
    d.privateTrack === false &&
    d.id &&
    d.length > 0 &&
    d.bins?.length
  );
}

function sources(zone: Zone, s: Scene, query: Zone) {
  if (zone.waveStyle !== "mix") {
    const d = s.deck(zone);
    return publicWave(d) ? [d] : [];
  }
  // Use post-fader levels for membership only. A crossfade mustn't swap lanes.
  const tracks: DeckView[] = [];
  for (let i = 0; i < s.count; i++) {
    query.deck = i;
    const d = s.deck(query);
    if (publicWave(d)) tracks.push(d);
  }
  if (tracks.length > zone.waveRows) {
    tracks.sort((a, b) => b.level - a.level);
    tracks.length = zone.waveRows;
    tracks.sort((a, b) => a.index - b.index);
  }
  return tracks;
}

// In Stream the waveform rows carry their own credits. The separate
// Now playing layer above keeps any other audible tracks, including tracks
// whose waveform hasn't arrived yet.
export function inlineDecks(layout: Layout, s: Scene) {
  if (!layout.streamPreset) return [];
  const wave = layout.zones.find(
    (z) =>
      z.id === "Waveform1" &&
      z.content === "waveform" &&
      z.waveStyle === "mix" &&
      !z.bypassed &&
      z.opacity > 0 &&
      z.titles !== "never",
  );
  return wave ? sources(wave, s, { ...wave }) : [];
}

function caption(
  ctx: Ctx,
  d: DeckView,
  w: number,
  h: number,
  color: string,
  cache: Caption[],
  row: number,
) {
  const size = Math.min(w * 0.023, h * 0.74);
  const name = d.title?.trim();
  if (size < 10 || !name) return;
  const inset = w * 0.023;
  const font = face(size, 700);
  ctx.font = font;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  let line = cache[row];
  if (!line || line.name !== name || line.font !== font || line.width !== w) {
    const title = fit(ctx, name, w * 0.43);
    const end = inset + ctx.measureText(title).width;
    line = cache[row] = { name, font, width: w, title, end };
  }
  const { title, end } = line;
  const height = Math.min(h, size * 1.32);
  ctx.fillStyle = "#060b14df";
  ctx.beginPath();
  ctx.roundRect(
    inset / 4,
    (h - height) / 2,
    end + inset / 4,
    height,
    height * 0.12,
  );
  ctx.fill();
  ctx.fillStyle = color;
  ctx.fillRect(inset / 2, (h - size) / 2, inset / 5, size);
  ctx.fillStyle = ink;
  ctx.fillText(title, inset, h / 2 + size * 0.07);
}

function head(ctx: Ctx, w: number, h: number) {
  const x = w / 2;
  const bar = Math.max(2, Math.round(w / 213));
  ctx.fillStyle = dark;
  ctx.fillRect(x - bar, 0, 2 * bar, h);
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(x - bar / 2, 0, bar, h);
  const point = Math.min(h * 0.18, 2.1 * bar);
  ctx.beginPath();
  ctx.moveTo(x - point, 0);
  ctx.lineTo(x + point, 0);
  ctx.lineTo(x, point);
  ctx.fill();
}

// A stream preset shares the playing layer's visibility across the whole stack.
function streamCredits(layout: Layout, zone: Zone) {
  if (zone.titles === "never") return "none";
  if (
    !layout.streamPreset ||
    zone.id !== "Waveform1" ||
    zone.waveStyle !== "mix"
  )
    return "caption";
  const credits = layout.zones.find(
    (z) =>
      z.id === "Playing1" && z.content === "deck" && z.display === "playing",
  );
  return credits &&
    !credits.bypassed &&
    credits.opacity > 0 &&
    credits.titles !== "never"
    ? "inline"
    : "none";
}

function inlineCredit(
  ctx: Ctx,
  d: DeckView,
  w: number,
  row: number,
  layout: Layout,
) {
  if (!d.title?.trim()) return;
  ctx.save();
  const width = w * 0.43;
  const height = Math.min(w * 0.05, row);
  ctx.translate(w * 0.035, (row - height) / 2);
  nowPlaying(ctx, [d], width, height, layout, true);
  ctx.restore();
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
  let strip = strips.get(zone);
  if (!strip) {
    strip = { query: { ...zone }, waves: [], captions: [] };
    strips.set(zone, strip);
  }
  const tracks = sources(zone, s, strip.query);
  if (!tracks.length) return;
  const align = zone.waveStyle === "mix" ? zone.waveAlign : "fill";
  const row = h / (align === "fill" ? tracks.length : zone.waveRows);
  const stack = row * tracks.length;
  const top =
    (h - stack) * (align === "bottom" ? 1 : align === "center" ? 0.5 : 0);
  ctx.translate(0, top);
  const inset = Math.round(row * 0.05);
  const trace = Math.floor(row) - 2 * inset;
  // A monitor can be much smaller than its layout. Keep the same beat span
  // and playhead, but only trace the columns the monitor can show.
  const scale = s.monitorScale ?? 1;
  const width = Math.max(1, Math.min(1920, Math.ceil(Math.floor(w) * scale)));
  const height = Math.max(1, Math.min(160, Math.ceil(trace * scale)));
  const alpha = zone.waveBackground ?? defaultWaveBackground(zone.waveStyle);
  waveBackdrop(ctx, alpha, "#040913", 0, 0, w, stack);
  ctx.save();
  const mode = streamCredits(layout, zone);
  for (const [i, d] of tracks.entries()) {
    const { titleColor } = deckInk(layout, d.index);
    const wave = (strip.waves[i] ??= new DeckWave());
    const image = wave.draw(
      d,
      s,
      width,
      height,
      zone.beats,
      titleColor,
      "deck",
    );
    ctx.drawImage(image, 0, inset, w, trace);
    waveBackdrop(ctx, alpha, "#02071655", 0, 0, w / 2, row);
    if (mode === "inline") inlineCredit(ctx, d, w, row, layout);
    else if (mode === "caption")
      caption(ctx, d, w, row, titleColor, strip.captions, i);
    ctx.translate(0, row);
  }
  ctx.restore();
  head(ctx, w, stack);
}
