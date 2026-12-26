// The sound load meter in the bottom bar. Sound cuts out at 100%, so that is
// the end of the scale, and the scale is even. The desk holds the recent
// worst (desk/health/meter.rs) and warns from 70%.
export type Load = [now: number, worst: number];
export type Tone = "" | "high" | "over";
export const loadTone = (percent: number): Tone =>
  percent >= 100 ? "over" : percent >= 70 ? "high" : "";
/** The share of the meter to fill, or where the mark goes. */
export const loadAt = (percent: number) =>
  Math.min(1, Math.max(0, percent / 100));
/** An even line across `width`, the newest reading at its end. */
export function loadLine(
  history: number[],
  steps: number,
  width: number,
  height: number,
) {
  return history
    .slice(-steps)
    .map((v, i, all) => {
      const x = width - ((all.length - 1 - i) * width) / (steps - 1);
      return `${+x.toFixed(1)},${+((1 - loadAt(v)) * height).toFixed(1)}`;
    })
    .join(" ");
}
export function timeLeft(minutes: number) {
  const hours = Math.floor(minutes / 60);
  return hours >= 100
    ? "over 100 h"
    : (hours ? hours + " h " : "") + (minutes % 60) + " min";
}
/** "8.4 GB". Task Manager counts the same way. */
export const memorySize = (mb: number) =>
  mb < 1000 ? mb + " MB" : (mb / 1024).toFixed(1) + " GB";
