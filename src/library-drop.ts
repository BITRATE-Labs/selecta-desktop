export function uniqueAdds(
  existing: string[],
  incoming: string[],
  original?: string,
) {
  const seen = new Set(existing);
  if (original && seen.has(original) && incoming.length === 1) return [];
  return incoming.filter((id) => {
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

// Pixels per second. Leave room to hover without moving even in short panes.
export function edgeSpeed(y: number, height: number) {
  if (y < 0 || y > height || height <= 0) return 0;
  const edge = Math.min(56, height / 4);
  const depth = 1 - Math.min(y, height - y) / edge;
  return depth > 0 ? Math.sign(y - height / 2) * 850 * depth ** 1.5 : 0;
}
