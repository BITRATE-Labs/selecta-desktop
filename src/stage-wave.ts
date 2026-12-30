import type { DeckView, Scene } from "./stage-draw";
import { Painter, type Lane } from "./wave-painter";

const silent = new Uint8Array();

/** Keep the enclosing layer's opacity for the trace, playhead and lettering. */
export function waveBackdrop(
  ctx: CanvasRenderingContext2D,
  alpha: number,
  fill: string | CanvasGradient,
  x: number,
  y: number,
  w: number,
  h: number,
) {
  if (alpha <= 0) return;
  const previous = ctx.globalAlpha;
  ctx.globalAlpha = previous * alpha;
  ctx.fillStyle = fill;
  ctx.fillRect(x, y, w, h);
  ctx.globalAlpha = previous;
}

/** Keep the scroll tile and the deck transport in sync on every Stage surface. */
export class DeckWave {
  private readonly canvas = new OffscreenCanvas(1, 1);
  private readonly painter = new Painter(this.canvas);

  draw(
    d: DeckView,
    s: Scene,
    w: number,
    h: number,
    beats: number,
    color: string,
    waveColor: Lane["waveColor"] = "3band",
  ) {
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
      points: [],
      ruler: false,
      waveColor,
      fitQuiet: true,
      loop_in: d.loop_in,
      loop_out: d.loop_out,
      overview: false,
    };
    this.painter.setup(lane, d.bins ?? silent);
    this.painter.draw(s.frame, s.t);
    return this.canvas;
  }
}
