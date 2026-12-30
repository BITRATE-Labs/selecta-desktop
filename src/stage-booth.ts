import type { DeckView } from "./stage-draw";
import type { Layout, Zone } from "./stage-layout";
import { face, ink, platterNumber } from "./stage-canvas";
import { headline } from "./stage-track-card";
import { music } from "./stage-music";

const turn = 2 * Math.PI;
const night = "#070919";
const pearl = "#fff6e4";

// Orbit folds one 2368 × 84 ribbon into two tiles and repeats it around the
// room. Give both tiles the same origin, including the gradient at each join.
export function drawBand(
  ctx: CanvasRenderingContext2D,
  zone: Zone,
  w: number,
  h: number,
  layout: Layout,
) {
  const length = w * zone.parts;
  const phase = (music.showBeat / 32) % 1;
  const tint =
    layout.deckColors[Math.max(0, music.lead) % layout.deckColors.length];
  ctx.save();
  ctx.fillStyle = night;
  ctx.fillRect(0, 0, w, h);
  ctx.translate(-zone.part * w, 0);
  const start = phase * length;
  const foil = ctx.createLinearGradient(
    start - length,
    0,
    start + 2 * length,
    0,
  );
  for (let k = 0; k < 3; k++) {
    foil.addColorStop(k / 3, "#22778d");
    foil.addColorStop((k + 0.14) / 3, "#4fe2d4");
    foil.addColorStop((k + 0.23) / 3, pearl);
    foil.addColorStop((k + 0.36) / 3, "#f5aa90");
    foil.addColorStop((k + 0.55) / 3, "#835b89");
    foil.addColorStop((k + 0.79) / 3, "#244068");
  }
  foil.addColorStop(1, "#22778d");
  // The two reflected edges turn over at different rates across the width.
  // Every oscillation makes a whole number of turns in one repeat.
  const fold = (x: number) => turn * (x / length - phase);
  const y = (a: number) =>
    h * (0.5 + 0.18 * Math.sin(2 * a) + 0.09 * Math.cos(a));
  const thickness = h * (0.19 + 0.07 * music.energy + 0.07 * music.release);
  const step = w / 80;
  const left = zone.part * w;
  ctx.beginPath();
  for (let i = -1; i <= 81; i++) {
    const x = left + i * step;
    const a = fold(x);
    ctx.lineTo(x, y(a) - thickness * Math.sin(a));
  }
  for (let i = 81; i >= -1; i--) {
    const x = left + i * step;
    const a = fold(x);
    ctx.lineTo(x, y(a) + thickness * Math.sin(a));
  }
  ctx.closePath();
  ctx.fillStyle = foil;
  ctx.fill();
  ctx.beginPath();
  for (let i = -1; i <= 81; i++) {
    const x = left + i * step;
    const a = fold(x);
    ctx.lineTo(x, y(a) - thickness * Math.sin(a));
  }
  ctx.lineWidth = h * 0.17;
  ctx.globalAlpha = 0.24;
  ctx.strokeStyle = tint;
  ctx.stroke();
  ctx.lineWidth = h * 0.075;
  ctx.globalAlpha = 0.84;
  ctx.strokeStyle = foil;
  ctx.stroke();
  ctx.restore();
  ctx.fillStyle = night;
  ctx.globalAlpha = Math.max(0, 0.8 - music.field * 2.5);
  ctx.fillRect(0, 0, w, h);
  ctx.globalAlpha = 1;
}

function tempoLabel(d: DeckView, loaded: boolean) {
  return loaded && d.bpm > 0 ? String(Math.round(d.bpm)) : "--";
}

function playerState(d: DeckView, loaded: boolean, onAir: boolean) {
  if (!loaded) return "EMPTY";
  if (d.playing) return onAir ? "AIR" : "PLAY";
  return Math.abs(d.pos - d.cue) < 4800 ? "CUE" : "STOP";
}

function playerDial(
  ctx: CanvasRenderingContext2D,
  d: DeckView,
  tint: string,
  loaded: boolean,
  compact: boolean,
) {
  ctx.save();
  if (compact) ctx.scale(0.55, 0.55);
  ctx.lineWidth = 9;
  ctx.strokeStyle = "#25283e";
  ctx.beginPath();
  ctx.arc(49, 49, 35, 0, turn);
  ctx.stroke();
  if (loaded && d.beat > 0) {
    const angle = ((d.pos - d.grid) / (4 * d.beat) - 0.25) * turn;
    ctx.strokeStyle = tint;
    ctx.beginPath();
    ctx.arc(49, 49, 35, angle - 0.25 * turn, angle);
    ctx.stroke();
  }
  ctx.font = face(46, 700);
  ctx.fillStyle = tint;
  platterNumber(ctx, d.index + 1, 49, 49);
  ctx.restore();
}

// A player has just 141 × 77 pixels in the 720p encode. The number stays
// still inside a four-beat dial. The straight line is progress through the song.
export function drawPlayer(
  ctx: CanvasRenderingContext2D,
  d: DeckView,
  color: string,
  w: number,
  h: number,
  zone: Zone,
  title?: string,
) {
  const loaded = !!d.id && d.length > 0;
  const onAir =
    loaded && d.playing && (music.decks[d.index]?.audible ?? 0) > 0.5;
  const state = playerState(d, loaded, onAir);
  ctx.save();
  ctx.scale(w / 212, h / 116);
  ctx.fillStyle = night;
  ctx.fillRect(0, 0, 212, 116);
  const tint = loaded ? color : "#59617a";
  playerDial(ctx, d, tint, loaded, !!title);
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  if (title) {
    ctx.fillStyle = pearl;
    ctx.font = face(30, 700);
    ctx.fillText(tempoLabel(d, true), 87, 26);
    ctx.fillStyle = onAir ? tint : "#1a1f36";
    ctx.fillRect(122, 10, 80, 32);
    ctx.fillStyle = onAir ? night : tint;
    ctx.font = face(20, 700);
    ctx.fillText(state, 162, 26);
    const { rows, size } = headline(
      ctx,
      title,
      192,
      zone.titleLines,
      Math.round(20 * zone.titleScale),
      43,
    );
    ctx.fillStyle = ink;
    ctx.font = face(size, 750);
    rows.forEach((row, index) =>
      ctx.fillText(
        row,
        106,
        73 + (index - (rows.length - 1) / 2) * size * 1.08,
      ),
    );
  } else {
    ctx.fillStyle = loaded ? pearl : tint;
    ctx.font = '700 48px "Segoe UI", sans-serif';
    ctx.fillText(tempoLabel(d, loaded), 150, 29, 104);
    ctx.fillStyle = onAir ? tint : "#1a1f36";
    ctx.fillRect(98, 55, 104, 35);
    ctx.fillStyle = onAir ? night : tint;
    ctx.font = '700 29px "Segoe UI", sans-serif';
    ctx.fillText(state, 150, 71, 96);
  }
  ctx.fillStyle = "#25283e";
  ctx.fillRect(10, 99, 192, 10);
  if (loaded) {
    ctx.fillStyle = tint;
    ctx.fillRect(10, 99, 192 * Math.max(0, Math.min(1, d.pos / d.length)), 10);
  }
  ctx.restore();
}
