import { dropPairs, timingKey, knownDrops } from "./drop-timing.ts";
import { landmarks } from "./smart-snap.ts";
import type { Song, Deck } from "./api";
export type Group = { id: string; at: number }[];
export type Tag = {
  at: number;
  color: string;
  group: number;
  key: string;
  slot: number;
  order: number;
};
export function capture(decks: Deck[], songs: (Song | undefined)[]): Group {
  return decks
    .flatMap((d, i) => {
      if (!d.playing || !d.length || !d.id) return [];
      const point = landmarks(d, songs[i], true).findLast((p) => p.at <= d.pos);
      return [{ id: d.id, at: point?.at ?? 0 }];
    })
    .sort((a, b) => a.id.localeCompare(b.id) || a.at - b.at);
}
export function activeTags(
  groups: Group[],
  ids: string[],
  previous?: Map<string, Tag[]>,
) {
  const result = new Map<string, Tag[]>(),
    loaded = new Set(ids);
  // Marks are prepended and re-read from storage. Array indices and object
  // identity can both change while the same points are on screen.
  const prior = new Map<string, Tag>();
  for (const list of previous?.values() ?? [])
    for (const tag of list) prior.set(tag.key, tag);
  const matches = groups.flatMap((group, index) => {
    const visible = group.filter((p) => loaded.has(p.id));
    if (visible.length < Math.min(2, group.length) || !visible.length)
      return [];
    const key = JSON.stringify(group);
    return [{ index, visible, key, old: prior.get(key) }];
  });
  // Draw retained marks first so a new double at the same cue stacks beside it.
  matches.sort(
    (a, b) => (a.old?.order ?? Infinity) - (b.old?.order ?? Infinity),
  );
  const used = new Set<number>();
  let next = 0;
  for (const [order, { index, visible, key, old }] of matches.entries()) {
    while (used.has(next)) next++;
    const slot = old?.slot ?? next;
    used.add(slot);
    const hue = (174 + slot * 137) % 360;
    const color = "hsl(" + hue + " 94% 65%)";
    for (const p of visible) {
      const list = result.get(p.id) ?? [];
      list.push({ at: p.at, color, group: index, key, slot, order });
      result.set(p.id, list);
    }
  }
  return result;
}
function keyWeight(a: string, b: string) {
  if (!/^(?:[1-9]|1[0-2])[AB]$/.test(a) || !/^(?:[1-9]|1[0-2])[AB]$/.test(b))
    return 0;
  if (a === b) return 40;
  const n = Number(a.slice(0, -1)),
    k = Number(b.slice(0, -1));
  if (a.at(-1) !== b.at(-1)) {
    if (
      (a.endsWith("A") ? n - k : k - n) + 3 === 0 ||
      (a.endsWith("A") ? n - k : k - n) === 9
    )
      return 34;
    return n === k ? 30 : 0;
  }
  return [1, 11].includes(Math.abs(n - k)) ? 25 : 0;
}
export function genres(value = "") {
  return value
    .split(/[,;|]/)
    .map((t) => t.trim())
    .filter(Boolean);
}
export function matchesGenre(song: Song, genre: string) {
  return (
    !genre ||
    genres(song.meta?.Genre).some(
      (t) => t.toLowerCase() === genre.toLowerCase(),
    )
  );
}
export function queuePicks(
  rows: Song[],
  queued: string[],
  native?: Record<string, { id: string }>,
) {
  const canonical = (id: string) => native?.[id]?.id ?? id;
  const seen = new Set(queued.map(canonical));
  const picks: Song[] = [];
  for (const s of rows) {
    const id = canonical(s.id);
    if (s.remote || s.unavailable || seen.has(id)) continue;
    seen.add(id);
    picks.push(s);
    if (picks.length === 5) break;
  }
  return picks;
}
// Count distinct common neighbours per deck. Repeated marks and several
// unrelated decks must not manufacture a strong connection.
function sharedPartners(
  groups: Group[],
  loaded: Set<string>,
  direct: Map<string, number>,
) {
  const links = new Map<string, Set<string>>();
  for (const group of groups) {
    for (const { id } of group) {
      const peers = links.get(id) ?? new Set<string>();
      for (const other of group) if (other.id !== id) peers.add(other.id);
      links.set(id, peers);
    }
  }
  const best = new Map<string, number>();
  for (const id of loaded) {
    const counts = new Map<string, number>();
    for (const partner of links.get(id) ?? []) {
      if (loaded.has(partner)) continue;
      for (const candidate of links.get(partner) ?? []) {
        if (loaded.has(candidate) || direct.has(candidate)) continue;
        const n = (counts.get(candidate) ?? 0) + 1;
        counts.set(candidate, n);
        if (n >= 2 && n > (best.get(candidate) ?? 0)) best.set(candidate, n);
      }
    }
  }
  return best;
}
export function recommend(
  rows: Song[],
  ids: string[],
  key: string,
  bpm: number,
  artist: string,
  groups: Group[],
  wheel: (s: Song) => string,
  delays: number[] = [],
  previous = knownDrops(),
  played?: ReadonlySet<string>,
  genre = "",
  recorded: readonly [string, string][] = [],
) {
  const styles = new Set(genres(genre).map((t) => t.toLowerCase()));
  const reasons = new Map<string, string>();
  const loaded = new Set(ids),
    matches = new Map<string, number>();
  for (const g of groups) {
    const count = new Set(g.filter((p) => loaded.has(p.id)).map((p) => p.id))
      .size;
    if (count)
      for (const p of g)
        matches.set(p.id, Math.max(matches.get(p.id) ?? 0, count));
  }
  const partners = new Set<string>();
  for (const [a, b] of recorded) {
    if (loaded.has(a)) partners.add(b);
    if (loaded.has(b)) partners.add(a);
  }
  const shared = sharedPartners(groups, loaded, matches);
  const artists = new Set(
    artist
      .toLowerCase()
      .split(/[,;&]/)
      .map((s) => s.trim())
      .filter(Boolean),
  );
  const ranked = rows
    .filter((s) => !s.unavailable && !loaded.has(s.id) && !played?.has(s.id))
    .map((s) => {
      const delta =
        bpm > 0 && s.marks.bpm > 0 ? Math.abs(s.marks.bpm / bpm - 1) : 1;
      const delayed =
        delays.length > 0 &&
        delta <= 0.06 &&
        (dropPairs(s).some((p) => delays.includes(p.beats)) ||
          previous.get(timingKey(s))?.some((n) => delays.includes(n)));
      const tempo =
        delta <= 0.06
          ? 32 - 200 * delta
          : Math.max(0, 20 - 150 * (delta - 0.06));
      const same = s.artist
        .toLowerCase()
        .split(/[,;&]/)
        .some((a) => artists.has(a.trim()));
      const style = styles.size
        ? genres(s.meta?.Genre).find((t) => styles.has(t.toLowerCase()))
        : undefined;
      const weight = keyWeight(key, wheel(s));
      const common = shared.get(s.id) ?? 0;
      const why = [
        matches.has(s.id) && "Marked mix",
        partners.has(s.id) && "Recorded double",
        common > 0 && common + " shared mix partners",
        delayed && "Matching drop delay",
        weight === 40 && "Same key",
        weight === 34 && "Parallel key",
        weight === 30 && "Relative key",
        weight === 25 && "Adjacent key",
        tempo > 0 && s.marks.bpm + " BPM",
        same && "Same artist",
        style,
      ]
        .filter(Boolean)
        .join(" · ");
      if (why) reasons.set(s.id, why);
      return {
        s,
        score:
          (matches.get(s.id) ?? 0) * 80 +
          (partners.has(s.id) && !matches.has(s.id) ? 36 : 0) +
          Math.min(18, common * 5) +
          weight +
          (style ? 6 : 0) +
          tempo +
          (same ? 5 : 0) +
          (delayed ? 12 : 0),
      };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .map((x) => x.s);
  return { rows: ranked, reasons };
}
export function rank(...args: Parameters<typeof recommend>) {
  return recommend(...args).rows;
}
