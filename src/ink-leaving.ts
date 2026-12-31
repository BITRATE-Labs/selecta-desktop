import type { Role, RoomMessage } from "./api";
import { alongCurve, type Point } from "./pen-stroke.ts";

// The same numbers are in room/src/stage/annotations.rs. The clock takes the
// mark away a moment after it has left here.
const REST = 2500;
/** Which end of a stroke leaves first. "end" draws it backwards, "start"
 * follows the pen like the trail of a laser pointer. */
const leavesFrom: "end" | "start" = "end";
// The end fades out over this many pixels, in steps of a thinner line each.
const tail = 72;
const steps = 6;
const drain = 180;
const frames = 48;

type Leaving = { id: number; role: Role; seen: number; ms: number };

/** When each stroke starts to leave. One that came while the one before still
 * rested belongs to the same drawing, which leaves in reverse order. */
export function leavingTimes(strokes: Leaving[]) {
  const starts = new Map<number, number>();
  const later = new Map<Role, { seen: number; end: number }>();
  for (const { id, role, seen, ms } of strokes.toReversed()) {
    const next = later.get(role);
    const start = next && next.seen < seen + REST ? next.end : seen + REST;
    starts.set(id, start);
    later.set(role, { seen, end: start + ms });
  }
  return starts;
}

/** How long a stroke takes to leave. */
export const leavingMs = (m: RoomMessage) =>
  m.message.kind === "drawing" && !m.message.pinned
    ? m.message.times.reduce((sum, t) => sum + t, 0)
    : undefined;

/** Take a stroke away at the pace it was drawn. The browser runs it: nothing
 * here happens per frame. Returns how to stop. */
export function leave(
  svg: SVGSVGElement,
  points: Point[],
  times: number[],
  delay: number,
) {
  // Until then the stroke stays as it was, to the pixel.
  const timing = { delay, fill: "forwards" } as const;
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
    const fade = svg.animate([{ opacity: 1 }, { opacity: 0 }], {
      ...timing,
      duration: 500,
    });
    return () => fade.cancel();
  }
  const at = alongCurve(points);
  const length = at[at.length - 1];
  const total = times.reduce((sum, t) => sum + t, 0);
  const backwards = leavesFrom === "end";
  // Where the pen was, this long after it started.
  const pen = (ms: number) => {
    let from = 0;
    for (let i = 1; i < times.length; i++) {
      if (ms <= from + times[i])
        return at[i - 1] + ((at[i] - at[i - 1]) * (ms - from)) / times[i];
      from += times[i];
    }
    return length;
  };
  const edges = Array.from({ length: frames + 1 }, (_, i) => {
    const ms = (total * i) / frames;
    return { ms, edge: pen(backwards ? total - ms : ms) };
  });
  // Then the faded end follows the last of the line off the paper.
  edges.push({
    ms: total + drain,
    edge: backwards ? -tail - 8 : length + tail + 8,
  });
  const duration = total + drain;
  const gap = 2 * (length + tail) + 50;
  const run = (
    path: Element,
    dash: number,
    offset: (edge: number) => number,
  ) => {
    return path.animate(
      edges.map(({ ms, edge }) => ({
        visibility: "visible",
        strokeDasharray: dash + "px " + gap + "px",
        strokeDashoffset: offset(edge) + "px",
        offset: ms / duration,
      })),
      { ...timing, duration },
    );
  };
  const extra: Element[] = [];
  const running: Animation[] = [];
  for (const body of [...svg.children]) {
    const width = parseFloat(getComputedStyle(body).strokeWidth);
    const alpha = parseFloat(getComputedStyle(body).opacity);
    const whole = length + 4;
    running.push(
      run(body, whole, (edge) => (backwards ? whole - edge - 4 : -edge)),
    );
    let last = body;
    for (let i = 1; i <= steps; i++) {
      const reach = (tail * i) / steps;
      const line = body.cloneNode() as SVGPathElement;
      line.style.strokeWidth = width * (1 - i / (steps + 1)) + "px";
      line.style.visibility = "hidden";
      line.style.opacity = String(alpha * (0.9 - 0.1 * i));
      running.push(
        run(line, reach + 4, (edge) => (backwards ? 4 - edge : reach - edge)),
      );
      last.after(line);
      last = line;
      extra.push(line);
    }
  }
  return () => {
    running.forEach((a) => a.cancel());
    extra.forEach((line) => line.remove());
  };
}
