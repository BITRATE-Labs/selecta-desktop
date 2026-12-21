import type { Lane } from "./wave-painter";

type Marks = Pick<Lane, "points" | "cue" | "drop" | "w">;

// Painting and hit testing must agree when nearby marks compete for space.
export function* visibleAuto(lane: Marks, x: (at: number) => number) {
  let previous = -10;
  for (const point of lane.points) {
    if (!point.auto) continue;
    const px = x(point.at);
    if (
      px < 0 ||
      px > lane.w ||
      px - previous < 10 ||
      Math.abs(x(lane.cue) - px) < 7 ||
      (lane.drop > 0 && Math.abs(x(lane.drop) - px) < 7) ||
      lane.points.some((p) => !p.auto && Math.abs(x(p.at) - px) < 9)
    )
      continue;
    previous = px;
    yield point.at;
  }
}

export function waveClick(
  lane: Marks & Pick<Lane, "h" | "span" | "length" | "overview" | "markers">,
  from: number,
  mouseX: number,
  mouseY: number,
  shift: boolean,
  target: number | undefined,
) {
  const fallback = lane.overview ? target : undefined;
  if (shift || !lane.markers || !lane.w || !lane.span) return fallback;
  // Leave the middle of the platter available for scratching.
  if (!lane.overview && Math.min(mouseY, lane.h - mouseY) > 8) return;
  const x = (at: number) => ((at - from) * lane.w) / lane.span;
  let nearest: number | undefined;
  let distance = Infinity;
  function consider(at: number) {
    const px = x(at);
    if (at < 0 || at >= lane.length || px < 0 || px > lane.w) return;
    const delta = Math.abs(px - mouseX);
    if (delta <= 8 && delta < distance) {
      distance = delta;
      nearest = at;
    }
  }
  for (const point of lane.points) if (!point.auto) consider(point.at);
  consider(lane.cue);
  if (lane.drop > 0) consider(lane.drop);
  for (const at of visibleAuto(lane, x)) consider(at);
  return nearest ?? fallback;
}
