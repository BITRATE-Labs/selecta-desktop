export const rates = [24, 25, 30, 50, 60];
export function frameGate(fps: number) {
  const period = 1000 / fps;
  let next: number | undefined;
  return (t: number) => {
    if (next !== undefined && t + 0.5 < next) return false;
    next =
      next === undefined || t - next > 4 * period
        ? t + period
        : next +
          period * (1 + Math.floor(Math.max(0, t - next + 0.5) / period));
    return true;
  };
}
export function liveSize(width: number, height: number, w: number, h: number) {
  return width >= 640 && width <= 3840 && width * 9 === height * 16
    ? [width, height]
    : [w, h];
}
