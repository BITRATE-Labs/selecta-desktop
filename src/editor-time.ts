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

type GridOrigin = { grid: number; bar_offset: number; phrase_offset: number };

// Translate markers for fine timing corrections only. A different beat,
// phrase grouping or tempo needs its own analysis.
type CueGrid = Partial<GridOrigin> & { grid: number };
const phaseBars = (g: CueGrid) =>
  (g.bar_offset ?? 0) + 4 * (g.phrase_offset ?? 0);

// Compare recurring boundaries, not the timestamps chosen to anchor them.
export function gridDifference(...args: Parameters<typeof compareGrids>) {
  return compareGrids(...args)?.detail;
}
export function compareGrids(
  current: CueGrid & { bpm: number },
  detected: CueGrid & { bpm: number },
  hz: number,
  includePhrases = true,
) {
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
  const nearest = (n: number, period: number) =>
    n - period * Math.round(n / period);
  const downbeat = nearest(whole, 4);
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
  if (!includePhrases) return;
  const bars = whole / 4 + phaseBars(detected) - phaseBars(current);
  for (const period of [4, 16]) {
    const shift = nearest(bars, period);
    if (!shift) continue;
    if (Math.abs(shift) === period / 2)
      return difference(
        `${period * 4}-beat groups differ by ${period / 2} bars`,
        shift,
        "bars",
      );
    const unit = Math.abs(shift) === 1 ? "bar" : "bars";
    return difference(
      `${period * 4}-beat groups start ${Math.abs(shift)} ${unit} ${when(shift)}`,
      shift,
      unit,
    );
  }
}

export function cueShift(from: CueGrid, to: CueGrid, beat: number) {
  const bars = Math.round((to.grid - from.grid) / (4 * beat));
  const delta = Math.round(to.grid - from.grid - bars * 4 * beat);
  if (
    Math.abs(delta) <= beat / 8 &&
    (phaseBars(to) + bars - phaseBars(from)) % 16 === 0
  )
    return delta;
}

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

// Relabel a nearby downbeat even when the selected beat is minutes away.
// Only the whole-beat displacement matters, never the cursor's fine timing.
export function downbeatShift(
  origin: GridOrigin,
  beat: number,
  length: number,
  target: { by: -1 | 1 } | { at: number },
) {
  if (!(beat > 0 && Number.isFinite(beat))) return null;
  const n =
    "by" in target
      ? target.by
      : Math.ceil((target.at - origin.grid) / beat - 0.5);
  const steps = n - 4 * Math.floor((n + 2) / 4);
  return shiftGrid(origin, Math.round(steps * beat), beat, length);
}

export function cursorFrame(
  frame: number,
  grid: number,
  beat: number,
  length: number,
  free: boolean,
) {
  return free || !Number.isFinite(beat) || beat <= 0
    ? atFrame(frame, length)
    : nearestBeat(frame, grid, beat, length);
}
