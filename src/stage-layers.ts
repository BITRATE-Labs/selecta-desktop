import type { Zone } from "./stage-layout";
import type { Music } from "./stage-music";

// Ping-pong surfaces are reused by every zone. Isolate alpha operations so
// masking an overlay never erases the picture below it.
function buffer() {
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d")!;
  return (w: number, h: number) => {
    if (canvas.width !== w) canvas.width = w;
    if (canvas.height !== h) canvas.height = h;
    ctx.resetTransform();
    ctx.clearRect(0, 0, w, h);
    return ctx;
  };
}
let scratch: ReturnType<typeof buffer>[] | undefined;
export function composite(
  ctx: CanvasRenderingContext2D,
  z: Zone,
  w: number,
  h: number,
  music: Music,
  mask: CanvasImageSource | undefined,
  paint: (layer: CanvasRenderingContext2D) => void,
  scale = 1,
) {
  // Stage smooths the band envelopes once, so tiled surfaces and both
  // sides of a transition follow the same attack and release.
  const opacity =
    z.opacityBand === "off"
      ? z.opacity
      : z.opacity * (1 - z.opacityDepth * (1 - music[z.opacityBand]));
  if (!opacity || (z.mask && !mask)) return;
  if (!z.stack.length && !mask && opacity === 1 && z.blend === "normal")
    return paint(ctx);
  scratch ??= [buffer(), buffer()];
  const W = Math.ceil(w * scale),
    H = Math.ceil(h * scale);
  let source = scratch[0](W, H);
  source.save();
  if (scale !== 1) source.scale(W / w, H / h);
  paint(source);
  source.restore();
  const kick = music.playing ? music.pulse * music.bass : 0;
  for (const [i, pass] of z.stack.entries()) {
    const out = scratch[(i + 1) % 2](W, H);
    out.save();
    if (pass === "mono") out.filter = "grayscale(1)";
    out.drawImage(source.canvas, 0, 0);
    switch (pass) {
      case "bloom":
        out.globalCompositeOperation = "screen";
        out.globalAlpha = 0.35 + 0.4 * kick;
        out.filter =
          "brightness(1.25) blur(" + Math.max(2, Math.round(H / 90)) + "px)";
        out.drawImage(source.canvas, 0, 0);
        break;
      case "mirror":
        out.beginPath();
        out.rect(W / 2, 0, W / 2, H);
        out.clip();
        out.translate(W, 0);
        out.scale(-1, 1);
        out.drawImage(source.canvas, 0, 0);
        break;
      case "zoom":
      case "spiral":
      case "radial": {
        const step =
          pass === "radial"
            ? 0.008 + kick * 0.012
            : 0.09 + (pass === "spiral" ? music.bass : kick) * 0.045;
        const turn =
          pass === "spiral"
            ? Math.sin((music.showBeat * Math.PI) / 8) *
              (0.035 + 0.105 * music.bass)
            : pass === "radial"
              ? 0.003 + 0.007 * kick
              : 0;
        out.translate(W / 2, H / 2);
        for (let j = 1; j <= 4; j++) {
          const size = 1 + j * step;
          out.globalAlpha = 0.36 / j;
          if (turn) out.rotate(turn);
          out.drawImage(
            source.canvas,
            (-W * size) / 2,
            (-H * size) / 2,
            W * size,
            H * size,
          );
        }
        break;
      }
    }
    out.restore();
    source = out;
  }
  if (mask) {
    source.save();
    source.globalCompositeOperation = "destination-in";
    source.drawImage(mask, 0, 0, W, H);
    source.restore();
  }
  ctx.globalAlpha = opacity;
  ctx.globalCompositeOperation =
    z.blend === "normal"
      ? "source-over"
      : z.blend === "add"
        ? "lighter"
        : z.blend;
  ctx.drawImage(source.canvas, 0, 0, w, h);
}
