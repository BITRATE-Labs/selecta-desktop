// The four slanted bars share geometry across the window and OBS badge.
export const bars = [
  [4, 12, "#2855cf"],
  [11, 21, "#995fff"],
  [18, 15, "#e28bff"],
  [25, 23, "#538bff"],
] as const;
export function logoPulse() {
  const values = [0, 0, 0, 0];
  let previous = 0,
    brightness = 0;
  return (time: number, volume: number, bass: number) => {
    const dt = previous ? Math.min(120, Math.max(0, time - previous)) : 50;
    previous = time;
    let target = Math.min(1, Math.max(0, volume));
    for (let i = 0; i < 4; i++) {
      const v = values[i];
      values[i] =
        v + (target - v) * (1 - Math.exp(-dt / (target > v ? 28 : 115)));
      target = v;
    }
    brightness +=
      (Math.min(1, Math.max(0, bass)) - brightness) * (1 - Math.exp(-dt / 65));
    return bars.map(([x, h, color], i) => {
      const height = Math.min(
        24,
        h +
          (i % 2 ? 2 : 7) * values[i] -
          3.5 * (values[(i + 2) % 4] - values[i]),
      );
      return { x, color, height, y: 12 - height / 2, glow: brightness * 0.25 };
    });
  };
}
