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

type Copies = ReadonlyMap<string, readonly { id: string }[]>;
type Aliases = Record<string, { id: string }>;

function includeCopies(
  played: Set<string>,
  ids: ReadonlySet<string>,
  groups: Copies,
  aliases?: Aliases,
) {
  for (const id of ids) {
    const members = groups.get(aliases?.[id]?.id ?? id);
    if (members) for (const member of members) played.add(member.id);
  }
}

export function withAliases(
  ids: ReadonlySet<string>,
  aliases?: Aliases,
  groups?: Copies,
) {
  if (!ids.size || (!aliases && !groups?.size)) return ids;
  const played = new Set(ids);
  if (groups?.size) includeCopies(played, ids, groups, aliases);
  for (const [key, row] of Object.entries(aliases ?? {}))
    if (played.has(row.id)) played.add(key);
  return played;
}
