export const defaultVideoRate = 3000;
export const videoRates = [2500, defaultVideoRate, 3500, 5000];
export const defaultStreamFps = 30;
export const streamFrameRates = [15, 20, 24, 25, defaultStreamFps];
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
/** Whether this is the page that Selecta draws itself and sends to Spout. */
export function ownOutput(query: URLSearchParams) {
  const venue = query.get("live");
  return (
    query.get("host") === "spout" && (venue === "simple" || venue === "orbit")
  );
}
export function liveSize(width: number, height: number, w: number, h: number) {
  return width >= 640 && width <= 3840 && width * 9 === height * 16
    ? [width, height]
    : [w, h];
}
