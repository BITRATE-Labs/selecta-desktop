import { dark, face, fit, ink, type Ctx } from "./stage-canvas";
import type { DeckView, Scene } from "./stage-draw";
import { defaultWaveBackground, type Layout, type Zone } from "./stage-layout";
import { deckInk, nowPlaying } from "./stage-now-playing";
import { DeckWave, waveBackdrop } from "./stage-wave";

// A draft and the two sides of a Take may all use the same layer id.
// Keep at most two scroll tiles per layer, released with its parsed layout.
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
  // Rank by the smoothed post-fader level. Keep the rows in deck order
  // through a crossfade so the two traces do not trade places.
  let first: DeckView | undefined, second: DeckView | undefined;
  for (let i = 0; i < s.count; i++) {
    query.deck = i;
    const d = s.deck(query);
    if (!publicWave(d)) continue;
    if (!first || d.level > first.level) {
      second = first;
      first = d;
    } else if (!second || d.level > second.level) second = d;
  }
  if (!first) return [];
  if (!second) return [first];
  return first.index < second.index ? [first, second] : [second, first];
}

// In Stream the two waveform rows carry their own credits. The separate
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
  backing: number,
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
    const title = fit(ctx, name, w * 0.32);
    const end = inset + ctx.measureText(title).width;
    line = cache[row] = { name, font, width: w, title, end };
  }
  const { title, end } = line;
  if (backing) {
    const shade = ctx.createLinearGradient(end, 0, end + w * 0.085, 0);
    shade.addColorStop(0, "#060b14fa");
    shade.addColorStop(1, "#060b1400");
    waveBackdrop(ctx, backing, shade, 0, 0, end + w * 0.085, h);
  }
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
  const row = h / tracks.length;
  const inset = Math.round(row * 0.05);
  const trace = Math.floor(row) - 2 * inset;
  // A monitor can be much smaller than its layout. Keep the same beat span
  // and playhead, but only trace the columns the monitor can show.
  const scale = s.monitorScale ?? 1;
  const width = Math.max(1, Math.min(1920, Math.ceil(Math.floor(w) * scale)));
  const height = Math.max(1, Math.min(160, Math.ceil(trace * scale)));
  const normal = defaultWaveBackground(zone.waveStyle);
  const alpha = zone.waveBackground ?? normal;
  const backing = Math.min(1, alpha / normal);
  waveBackdrop(ctx, alpha, "#040913", 0, 0, w, h);
  ctx.save();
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
    waveBackdrop(ctx, backing, "#02071655", 0, 0, w / 2, row);
    if (zone.titles !== "never") {
      if (
        layout.streamPreset &&
        zone.id === "Waveform1" &&
        zone.waveStyle === "mix"
      ) {
        const credits = layout.zones.find(
          (z) =>
            z.id === "Playing1" &&
            z.content === "deck" &&
            z.display === "playing",
        );
        if (
          credits &&
          !credits.bypassed &&
          credits.opacity > 0 &&
          credits.titles !== "never" &&
          d.title?.trim()
        ) {
          ctx.save();
          const width = w * 0.26;
          const height = Math.min(width * 0.195, row);
          ctx.translate(w * 0.035, (row - height) / 2);
          nowPlaying(ctx, [d], width, height, layout, backing);
          ctx.restore();
        }
      } else caption(ctx, d, w, row, titleColor, strip.captions, i, backing);
    }
    ctx.translate(0, row);
  }
  ctx.restore();
  head(ctx, w, h);
}
