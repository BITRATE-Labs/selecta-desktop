// A pixel turns the rim by one tick on a 3600-tick platter. The overview
// moves the needle, the scrolling waveform moves the record underneath it.
// Even a large pointer jump gives the wheel at most one short push.
export function rimImpulse(distance: number, overview: boolean, gain = 100) {
  return Math.max(
    -2160,
    Math.min(2160, (distance * (overview ? 24 : -24) * gain) / 100),
  );
}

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
  gain = 100,
) {
  const scale =
    ((fine ? Math.min(48, framesPerPixel * 0.12) : framesPerPixel) * gain) /
    100;
  const limit = (v: number) => Math.max(0, Math.min(length - 1, v));
  let x = start,
    at = from;
  const flick = flickTracker(x, time);
  return {
    move(next: number, absolute: number, now: number) {
      if (!overview && !fine) flick.move(next, now);
      at = limit(
        overview && !fine
          ? absolute
          : at + (overview ? 1 : -1) * (next - x) * scale,
      );
      x = next;
      return Math.round(at);
    },
    coast(now: number, threshold = 650, strength = 100) {
      if (overview || fine) return 0;
      return spinSpeed(flick.speed(now), threshold, strength);
    },
  };
}

// Use the last 65 ms of motion for both the calibration pad and the waveform.
// A stationary release or a late direction change must not start a spin.
export function flickTracker(x: number, time: number) {
  const recent = [{ x, time }];
  return {
    move(next: number, now: number) {
      if (recent[recent.length - 1].x === next) return;
      while (recent.length && now - recent[0].time > 65) recent.shift();
      recent.push({ x: next, time: now });
    },
    speed(now: number) {
      const first = recent[0],
        last = recent[recent.length - 1];
      const distance = last.x - first.x;
      if (
        now - last.time > 40 ||
        distance < 30 ||
        last.x < recent[recent.length - 2]?.x
      )
        return 0;
      return (distance * 1000) / Math.max(12, now - first.time);
    },
  };
}

export function spinSpeed(
  pixelsPerSecond: number,
  threshold: number,
  strength: number,
) {
  if (pixelsPerSecond < threshold) return 0;
  const speed = Math.min(5, Math.max(1.5, pixelsPerSecond * 0.0034));
  return -Math.min(7, Math.max(1, (speed * strength) / 100));
}
