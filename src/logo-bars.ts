// The four slanted bars share geometry across the window and OBS badge.
export const bars = [
  [4, 12, "#2855cf"],
  [11, 21, "#995fff"],
  [18, 15, "#e28bff"],
  [25, 23, "#538bff"],
] as const;
export const stillBars = bars.map(([x, height, color]) => ({
  x,
  color,
  height: height as number,
  y: 12 - height / 2,
  glow: 0,
}));
/** The shared four bars, centred at the origin. Shadow blur uses canvas pixels. */
export function drawLogoBars(
  ctx: CanvasRenderingContext2D,
  state: typeof stillBars,
  scale: number,
  spectrum?: Float32Array,
) {
  ctx.translate(3.8 - 16.5, -12);
  ctx.transform(1, 0, Math.tan((-16 * Math.PI) / 180), 1, 0, 0);
  const light = state[0].glow;
  const row = () => {
    for (const bar of state) {
      ctx.fillStyle = bar.color;
      ctx.beginPath();
      ctx.roundRect(bar.x, bar.y, 4, bar.height, 0.85);
      ctx.fill();
    }
  };
  if (spectrum) {
    // Bass, low mids, high mids and treble. Use one small edge and one
    // additive fill per bar. The static lettering stays at full contrast.
    row();
    const cuts = [0, 6, 14, 22, 30];
    ctx.globalCompositeOperation = "lighter";
    ctx.lineWidth = 1.6;
    for (let i = 0; i < state.length; i++) {
      const bar = state[i];
      let level = 0;
      for (let j = cuts[i]; j < cuts[i + 1]; j++)
        level = Math.max(level, spectrum[j] || 0);
      const gain = Math.min(0.83, light * 0.56 + level * 0.54);
      if (gain < 0.015) continue;
      ctx.fillStyle = ctx.strokeStyle = bar.color;
      ctx.beginPath();
      ctx.roundRect(bar.x, bar.y, 4, bar.height, 0.85);
      ctx.globalAlpha = gain * 0.22;
      ctx.stroke();
      ctx.globalAlpha = gain;
      ctx.fill();
    }
    return;
  }
  if (scale > 0 && light > 0.01) {
    ctx.shadowColor = "rgba(150,120,255," + light + ")";
    ctx.shadowBlur = 4 * scale;
    row();
    ctx.shadowColor = "transparent";
  }
  row();
  if (light > 0.01) {
    // Adding the bars to themselves brightens them, as a filter would.
    ctx.globalCompositeOperation = "lighter";
    ctx.globalAlpha = light;
    row();
  }
}
export function logoPulse(surface: "header" | "stage") {
  const stage = surface === "stage";
  const values = [0, 0, 0, 0],
    velocity = [0, 0, 0, 0];
  let last: number | undefined,
    glow = 0,
    slow = 0;
  return (time: number, volume: number, bass: number, beat = 0) => {
    const dt = Math.min(120, Math.max(0, time - (last ?? time - 16)));
    last = time;
    const level = Math.min(1, Math.sqrt(Math.max(0, volume)));
    const low = Math.min(1, Math.max(0, bass) * (stage ? 1 : 2));
    // Follow the body of the mix slowly so a loud master still has room to bounce.
    for (let ms = dt; ms > 0; ms -= 8) {
      const t = Math.min(ms, 8) / 1000;
      slow += (level - slow) * (1 - Math.exp(-t * 3));
      const hit = Math.max(0, level - slow);
      // Stage bands are already smoothed. Use the playing deck's beat for contrast.
      let target = stage
        ? Math.min(1.35, level * 0.19 + hit * 1.7 + low * 0.17 + beat * 1.1)
        : Math.min(1.2, level * 0.38 + hit * 2.4 + low * 0.42);
      glow +=
        ((stage
          ? Math.min(0.94, low * 0.26 + hit * 0.75 + beat * 0.92)
          : 0.76 * Math.min(0.82, low * 0.65 + hit * 0.85 + level * 0.12)) -
          glow) *
        (1 - Math.exp(-t * 19));
      for (let i = 0; i < 4; i++) {
        const v = values[i];
        velocity[i] +=
          ((target - v) * 1100 - velocity[i] * (stage ? 35 : 38)) * t;
        values[i] = v + velocity[i] * t;
        target = v;
      }
    }
    return bars.map(([x, h, color], i) => {
      const height = Math.max(
        8,
        Math.min(
          stage ? 40 : 34,
          h +
            (stage ? 1.08 : 0.8) *
              ((i % 2 ? 10 : 15) * values[i] +
                5 * (values[i] - values[(i + 2) % 4])),
        ),
      );
      return { x, color, height, y: 12 - height / 2, glow };
    });
  };
}
