// Snapshots repeat recent lifetime counts. Keep the high-water marks when
// clearing the set so an unchanged snapshot cannot bring old rows back.
export class SessionPlays {
  private counts = new Map<string, number>();
  ids: ReadonlySet<string> = new Set();
  observe(recent: [string, number][]) {
    let next: Set<string> | undefined;
    for (const [id, count] of recent) {
      if (count <= (this.counts.get(id) ?? 0)) continue;
      this.counts.set(id, count);
      if (!this.ids.has(id)) (next ??= new Set(this.ids)).add(id);
    }
    if (next) this.ids = next;
    return !!next;
  }
  clear() {
    this.ids = new Set();
  }
}

export function withAliases(
  ids: ReadonlySet<string>,
  aliases?: Record<string, { id: string }>,
) {
  if (!ids.size || !aliases) return ids;
  const played = new Set(ids);
  for (const [key, row] of Object.entries(aliases))
    if (ids.has(row.id)) played.add(key);
  return played;
}
