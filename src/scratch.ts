// Map the entire gesture in mixer frames. No clock readings or IPC replies
// participate in this calculation, so even a very late frame can't reverse it.
export function pointerTravel(
  start: number,
  from: number,
  length: number,
  framesPerPixel: number,
  overview: boolean,
  fine: boolean,
  time: number,
) {
  const scale = fine ? Math.min(48, framesPerPixel * 0.12) : framesPerPixel;
  const limit = (v: number) => Math.max(0, Math.min(length - 1, v));
  let x = start,
    at = from;
  let recent = [{ x, time }];
  return {
    move(next: number, absolute: number, now: number) {
      if (next !== x) {
        recent = recent.filter((sample) => now - sample.time <= 65);
        recent.push({ x: next, time: now });
      }
      at = limit(
        overview && !fine
          ? absolute
          : at + (overview ? 1 : -1) * (next - x) * scale,
      );
      x = next;
      return Math.round(at);
    },
    coast(now: number) {
      const first = recent[0],
        last = recent[recent.length - 1];
      if (overview || fine || now - last.time > 40 || x - first.x < 30)
        return 0;
      const speed = (x - first.x) / Math.max(12, now - first.time);
      return speed >= 0.65 ? -Math.min(5, Math.max(1.5, speed * 3.4)) : 0;
    },
  };
}
