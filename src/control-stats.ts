export const transports = ["traditional", "wide", "minimal", "snap"] as const;
export type Transport = (typeof transports)[number];
export function transportValid(value: unknown): value is Transport {
  return transports.some((t) => t === value);
}
export function transportDefault(): Transport {
  return "snap";
}

export type Point = { x: number; y: number; at: number };
export function nearMiss(
  p: Point | undefined,
  b: Pick<DOMRect, "left" | "right" | "top" | "bottom">,
  now: number,
) {
  if (!p || now - p.at > 750) return false;
  const gap = Math.hypot(
    Math.max(0, b.left - p.x, p.x - b.right),
    Math.max(0, b.top - p.y, p.y - b.bottom),
  );
  return gap > 0 && gap <= 8;
}
