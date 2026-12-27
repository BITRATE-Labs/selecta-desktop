export function scaleTempo(bpm: number, factor: 0.5 | 2) {
  const result = bpm * factor;
  return bpm >= 30 && bpm <= 360 && result >= 30 && result <= 360
    ? result
    : undefined;
}

export const atFrame = (frame: number, length: number) =>
  Math.max(0, Math.min(length - 1, Math.round(frame)));

// Match the engine's 8 ms allowance at the file edge only (48 kHz).
// Never let the tolerance swallow a pickup or move later grid lines.
export const openingSlack = (beat: number) => Math.min(384, beat / 20);
export function barsBeforeReference(grid: number, beat: number) {
  return Math.floor((grid + openingSlack(beat)) / (4 * beat));
}

// Match the ruler, including beats that land between two audio frames.
export function barBeat(frame: number, grid: number, beat: number) {
  if (!(beat > 0 && Number.isFinite(beat))) return "";
  const n = Math.floor((frame - grid) / beat);
  const index =
    4 * barsBeforeReference(grid, beat) +
    (frame >= Math.round(grid + (n + 1) * beat) ? n + 1 : n);
  return index < 0 ? "" : `${Math.floor(index / 4) + 1}.${(index % 4) + 1}`;
}

type Grid = { grid: number; bpm: number };

// Compare recurring boundaries, not the timestamps chosen to anchor them.
export function gridDifference(...args: Parameters<typeof compareGrids>) {
  return compareGrids(...args)?.detail;
}
export function compareGrids(current: Grid, detected: Grid, hz: number) {
  if (
    ![current.grid, detected.grid, current.bpm, detected.bpm, hz].every(
      Number.isFinite,
    ) ||
    current.bpm <= 0 ||
    detected.bpm <= 0 ||
    hz <= 0
  )
    return;
  const difference = (
    detail: string,
    value: number,
    unit: string,
    label = detail,
  ) => ({ detail, value, unit, label });
  const bpm = Number((detected.bpm - current.bpm).toFixed(2));
  if (bpm)
    return difference(
      `Tempo ${Math.abs(bpm)} BPM ${bpm > 0 ? "faster" : "slower"}`,
      bpm,
      "BPM",
    );
  const beat = (60 * hz) / current.bpm;
  const offset = (detected.grid - current.grid) / beat;
  const whole = Math.round(offset);
  const ms = Math.round(((offset - whole) * beat * 1000) / hz);
  const when = (n: number) => (n < 0 ? "earlier" : "later");
  if (Math.abs(ms) > 20)
    return difference(
      `Beat timing ${Math.abs(ms)} ms ${when(ms)}`,
      ms,
      "ms",
      `Beats ${Math.abs(ms)} ms ${when(ms)}`,
    );
  const downbeat = whole - 4 * Math.round(whole / 4);
  if (Math.abs(downbeat) === 2)
    return difference(
      "Beat 1 of the bar falls 2 beats away",
      2,
      "beats",
      "Bar starts 2 beats off",
    );
  if (downbeat)
    return difference(
      `Beat 1 of the bar falls 1 beat ${when(downbeat)}`,
      downbeat,
      "beat",
      `Bar starts 1 beat ${when(downbeat)}`,
    );
}

// Translate markers for fine timing corrections only. A different beat or
// tempo needs its own analysis.
export function cueShift(from: number, to: number, beat: number) {
  const bars = Math.round((to - from) / (4 * beat));
  const delta = Math.round(to - from - bars * 4 * beat);
  if (Math.abs(delta) <= beat / 8) return delta;
}

// The anchor is a downbeat. Rolling by one beat would relabel the whole song.
export function shiftGrid(
  origin: number,
  delta: number,
  beat: number,
  length: number,
) {
  const raw = origin + delta;
  const bar = beat * 4;
  const wraps =
    raw < 0
      ? Math.ceil(-raw / bar)
      : raw >= length
        ? -1 - Math.floor((raw - length) / bar)
        : 0;
  const grid = raw + wraps * bar;
  return grid >= 0 && grid < length ? grid : null;
}

// Work in absolute beat numbers. Advancing by a rounded number of frames
// shifts the grid on tracks such as the 174 BPM demo.
export function nearestBeat(
  at: number,
  grid: number,
  beat: number,
  length: number,
) {
  // On a tie, keep the earlier beat so the lead-in stays intact.
  const n = Math.ceil((at - grid) / beat - 0.5);
  const first = Math.ceil((-grid - openingSlack(beat)) / beat);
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

/** The nearest beat within `reach` frames, or else the exact place. */
export function cursorFrame(
  frame: number,
  grid: number,
  beat: number,
  length: number,
  reach: number,
) {
  const exact = atFrame(frame, length);
  if (!Number.isFinite(beat) || beat <= 0) return exact;
  const snapped = nearestBeat(frame, grid, beat, length);
  return Math.abs(snapped - frame) <= reach ? snapped : exact;
}
