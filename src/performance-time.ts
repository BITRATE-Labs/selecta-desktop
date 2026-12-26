export type PerformanceTime = { start?: number; silentSince?: number };
const minute = 60_000;

export function advance(
  current: PerformanceTime,
  now: number,
  playing: boolean,
  audible: boolean,
  reset = false,
): PerformanceTime {
  const { start, silentSince } = current;
  if (reset || start == null)
    return playing && audible ? { start: now } : reset ? {} : current;

  // A cut that began just before the minute still counts after the grace period.
  if (silentSince != null && now - silentSince >= 1000)
    return playing && audible ? { start: now } : {};
  if (audible) return silentSince == null ? current : { start };
  if (now - start >= minute || silentSince != null) return current;
  return { start, silentSince: now };
}

export function elapsed(ms: number) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(seconds / 3600);
  const two = (n: number) => String(n).padStart(2, "0");
  return (
    (hours ? hours + ":" : "") +
    two(Math.floor(seconds / 60) % 60) +
    ":" +
    two(seconds % 60)
  );
}
