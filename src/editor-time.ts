export const atFrame = (frame: number, length: number) =>
  Math.max(0, Math.min(length - 1, Math.round(frame)));

type GridOrigin = { grid: number; bar_offset: number; phrase_offset: number };

// The anchor is a downbeat. Rolling by one beat would relabel the whole song.
// Keep the same 16- and 64-beat accents when choosing an in-file downbeat.
export function shiftGrid(
  origin: GridOrigin,
  delta: number,
  beat: number,
  length: number,
) {
  const raw = origin.grid + delta;
  const bar = beat * 4;
  const wraps =
    raw < 0
      ? Math.ceil(-raw / bar)
      : raw >= length
        ? -1 - Math.floor((raw - length) / bar)
        : 0;
  const grid = raw + wraps * bar;
  if (!(grid >= 0 && grid < length)) return null;
  const offset =
    (((origin.bar_offset + 4 * origin.phrase_offset - wraps) % 16) + 16) % 16;
  return {
    grid,
    bar_offset: offset % 4,
    phrase_offset: Math.floor(offset / 4),
    wraps,
  };
}

// Work in absolute beat numbers. Advancing by a rounded number of frames
// shifts the grid on tracks such as the 174 BPM demo.
export function nearestBeat(
  at: number,
  grid: number,
  beat: number,
  length: number,
) {
  const n = Math.round((at - grid) / beat);
  const first = Math.ceil(-grid / beat);
  const last = Math.floor((length - 1 - grid) / beat);
  return atFrame(grid + Math.max(first, Math.min(last, n)) * beat, length);
}

export function stepBeat(
  at: number,
  grid: number,
  beat: number,
  length: number,
  count: number,
) {
  const index =
    count > 0
      ? Math.floor((at + 0.5 - grid) / beat)
      : Math.ceil((at - 0.5 - grid) / beat);
  return atFrame(grid + (index + count) * beat, length);
}

export function visibleRange(
  center: number,
  length: number,
  beat: number,
  beats: number,
) {
  const span = Math.max(1, Math.min(length, beat * beats));
  const start = Math.max(0, Math.min(length - span, center - span / 2));
  return { start, span };
}
