// Frame coordinates stay independent of canvas size and beat rounding.
export type AudioWindow = { start: number; span: number };
export type WindowGrip = "left" | "right" | "body";

const clamp = (n: number, lo: number, hi: number) =>
  Math.min(hi, Math.max(n, lo));
function fit(span: number, length: number, minimum: number) {
  return clamp(Math.round(span), Math.max(1, Math.round(minimum)), length);
}

export function zoomAround(
  view: AudioWindow,
  length: number,
  minimum: number,
  requested: number,
  anchor = 0.5,
): AudioWindow {
  const span = fit(requested, length, minimum);
  // A wheel notch past either stop must leave the view exactly where it was.
  if (span === view.span) return view;
  const start = clamp(
    Math.round(view.start + (view.span - span) * clamp(anchor, 0, 1)),
    0,
    length - span,
  );
  return { start, span };
}

export function dragWindow(
  view: AudioWindow,
  length: number,
  minimum: number,
  grip: WindowGrip,
  dxFrames: number,
  dy: number,
  anchor: number,
): AudioWindow {
  const end = view.start + view.span;
  if (grip === "left") {
    const span = fit(view.span - dxFrames, end, minimum);
    return { start: end - span, span };
  }
  if (grip === "right")
    return {
      start: view.start,
      span: fit(view.span + dxFrames, length - view.start, minimum),
    };
  // Always derive from the original grab, so reversing a drag is lossless.
  const zoom = Math.sign(dy) * Math.max(0, Math.abs(dy) - 4);
  const span = fit(view.span * 2 ** (zoom / 96), length, minimum);
  const start = clamp(
    Math.round(view.start + dxFrames + (view.span - span) * anchor),
    0,
    length - span,
  );
  return { start, span };
}

// Discard motion past a stop. Otherwise a long overshoot has to be
// unwound before the handle moves again, even with pointer capture.
export function windowDrag(
  view: AudioWindow,
  length: number,
  minimum: number,
  grip: WindowGrip,
  framesPerPixel: number,
  anchor: number,
) {
  let offsetX = 0,
    offsetY = 0;
  return (dx: number, dy: number) => {
    const x = dx * framesPerPixel - offsetX,
      y = dy - offsetY;
    const next = dragWindow(view, length, minimum, grip, x, y, anchor);
    if (grip === "body") {
      const base = view.start + (view.span - next.span) * anchor;
      offsetX += x - clamp(x, -base, length - next.span - base);
      // Once zoom starts, consume the initial four-pixel slop only once.
      const lo = 96 * Math.log2(minimum / view.span),
        hi = 96 * Math.log2(length / view.span);
      if (y < lo - 4) offsetY += y - (lo === 0 ? 4 : lo - 4);
      if (y > hi + 4) offsetY += y - (hi === 0 ? -4 : hi + 4);
    } else {
      const max =
        grip === "left" ? view.start + view.span : length - view.start;
      const delta = grip === "left" ? -x : x;
      const bounded = clamp(delta, minimum - view.span, max - view.span);
      offsetX += x - (grip === "left" ? -bounded : bounded);
    }
    return next;
  };
}

// The start of the view once `at` was chosen. One in view leaves it alone, any
// other is centred. A loop up to `end` comes whole if it fits.
export function reveal(
  { start, span }: AudioWindow,
  at: number,
  length: number,
  end = at,
) {
  const last = end - at <= span ? Math.max(end, at + 1) : at + 1;
  if (at >= start && last <= start + span) return start;
  return clamp(Math.round((at + last - span) / 2), 0, length - span);
}

// The start of a view that moved only as far as `at` needs to be inside it.
export function keepInView(
  start: number,
  span: number,
  at: number,
  length: number,
  ahead = 0,
) {
  return Math.max(
    0,
    Math.min(length - span, clamp(start, at - span + 1 + ahead, at)),
  );
}

// The selection belongs to the edit. Only move the view, including when
// the time is exactly at the first frame beyond the visible interval.
export function outside(view: AudioWindow, at: number) {
  if (at < view.start) return "left";
  if (at >= view.start + view.span) return "right";
  return undefined;
}

export function centerSelection(
  view: AudioWindow,
  at: number,
  length: number,
  end = at,
) {
  const last = end > at && end - at <= view.span ? end : at;
  return {
    start: clamp(
      Math.round((at + last - view.span) / 2),
      0,
      Math.max(0, length - view.span),
    ),
    span: view.span,
  };
}

// A normal wheel notch doubles or halves the view. Precision scroll events
// contribute their exact fractions, even if they arrive within a single frame.
export function scrollZoom(
  view: AudioWindow,
  length: number,
  minimum: number,
  requested: number,
  ratio: number,
  overview: boolean,
) {
  const at = ratio * length;
  if (overview && outside(view, at)) {
    const span = fit(requested, length, minimum);
    return centerSelection({ start: 0, span }, at, length);
  }
  return zoomAround(
    view,
    length,
    minimum,
    requested,
    overview ? (at - view.start) / view.span : ratio,
  );
}

// The same interpolation factor for start and span keeps the time under the
// pointer still throughout a zoom, not only at its endpoints.
export function zoomFrame(
  from: AudioWindow,
  to: AudioWindow,
  elapsed: number,
): AudioWindow {
  if (elapsed >= 115) return to;
  const t = 1 - (1 - Math.max(0, elapsed) / 115) ** 3;
  return {
    start: Math.round(from.start + (to.start - from.start) * t),
    span: Math.round(from.span + (to.span - from.span) * t),
  };
}

// Whole pixels, so markers as far apart as the eye can tell are a tie. A tie
// goes to the one not selected: a second click reaches the other marker.
export function nearestMarker(
  frames: number[],
  at: number,
  framesPerPixel: number,
  reach: number,
  selected: number,
): number | undefined {
  const far = (n: number) => Math.abs(n - at);
  const pixels = (n: number) => Math.round(far(n) / framesPerPixel);
  return frames
    .filter((n) => pixels(n) <= reach)
    .sort(
      (a, b) =>
        pixels(a) - pixels(b) ||
        +(a === selected) - +(b === selected) ||
        far(a) - far(b),
    )[0];
}

export function visibleBeats(n: number) {
  return n < 10 ? String(Number(n.toFixed(1))) : String(Math.round(n));
}

// Big steps near the playhead, four stops per octave when reading phrases.
export const waveScales = [
  4,
  8,
  16,
  32,
  ...Array.from({ length: 11 }, (_, power) =>
    [40, 48, 56, 64].map((beats) => beats * 2 ** power),
  ).flat(),
];
export function waveLimit(longestBeats: number) {
  const target = Math.max(64, longestBeats * 2);
  return waveScales.find((n) => n >= target) ?? waveScales.at(-1)!;
}
export function changeScale(current: number, out: boolean, maximum: number) {
  const i = waveScales.indexOf(current);
  if (out && current >= maximum) return current;
  return waveScales[
    Math.min(waveScales.length - 1, Math.max(0, i + (out ? 1 : -1)))
  ];
}
