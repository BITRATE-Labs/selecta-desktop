import type { Lane } from "./wave-painter";

type Marks = Pick<Lane, "points" | "cue" | "drop" | "w">;

// Pair marks at the same sample. Only their artwork moves, never the cue.
export function* mixDiamonds(
  tags: NonNullable<Lane["mixTags"]>,
  project: (at: number) => number,
  width: number,
  height: number,
  size: number,
) {
  const groups = new Map<number, string[]>();
  for (const { at, color } of tags) {
    const px = project(at);
    if (px < 0 || px > width) continue;
    const group = groups.get(px);
    if (group) group.push(color);
    else groups.set(px, [color]);
  }
  for (const [px, colors] of groups) {
    const cols = Math.ceil(colors.length / 2);
    const rows = Math.min(colors.length, 2);
    // Allow two pixels per diamond for its outline and separation.
    const step = Math.min(size * 2 + 2, height / rows, width / cols);
    const radius = Math.max(0, step / 2 - 1);
    const left = Math.max(
      0,
      Math.min(width - cols * step, px - (cols * step) / 2),
    );
    for (const [i, color] of colors.entries()) {
      const solo = i % 2 === 0 && i === colors.length - 1;
      const x = left + (Math.floor(i / 2) + 0.5) * step;
      const y = height / 2 + (solo ? 0 : i % 2 ? step / 2 : -step / 2);
      yield { x, y, radius, color };
    }
  }
}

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
