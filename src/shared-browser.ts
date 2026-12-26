import type { Role, Song } from "./api";
import type { SharedCrate, SharedIndex } from "./sharing";

// Keep provenance off local recordings, even if the same ID occurs in both
// libraries. Only a current, playable row may resolve a drag on the desk.
const origins = new WeakMap<Song, { owner: Role; token: string }>();
export const sharedOrigin = (song: Song) => origins.get(song);
export type RoomSource = SharedCrate & {
  source: string;
  items: Map<string, Song>;
};
export const roomSource = ({ owner, key }: SharedCrate) =>
  "room:" + JSON.stringify([owner, key]);
export function roomBrowser(crates: SharedCrate[]) {
  const sources = new Map<string, RoomSource>();
  const drops = new Map<string, Song>();
  for (const crate of crates) {
    const { owner, key } = crate;
    const source = roomSource(crate);
    const items = new Map<string, Song>();
    const tracks = crate.tracks.map((t) => {
      const token = "room:" + JSON.stringify([owner, key, t.id]);
      const row = {
        ...t,
        remote: true,
        unavailable: crate.dj
          ? t.unavailable
          : "The owner has disabled deck loading",
      };
      origins.set(row, { owner, token });
      if (!row.unavailable) drops.set(token, row);
      items.set(row.id, row);
      return row;
    });
    sources.set(source, { ...crate, source, items, tracks });
  }
  return { sources, drops };
}
/** The room's playlists after one page of a DJ's index arrives. A changed
 * library waits in `waiting` until its last page, then replaces the old one. */
export function indexCrates(
  crates: SharedCrate[],
  { owner, offset, lists, more }: SharedIndex,
  people: ReadonlyMap<Role, string>,
  revision: number,
  waiting: Map<Role, SharedIndex["lists"]>,
): SharedCrate[] {
  const name = people.get(owner);
  const others = () => crates.filter((c) => c.owner !== owner);
  if (!offset) waiting.delete(owner);
  if (!name) return others();
  const shown = crates.some((c) => c.owner === owner);
  const held = shown ? waiting.get(owner) : undefined;
  if (more && shown && (held || !offset)) {
    if (held) {
      held.push(...lists);
      return crates;
    }
    waiting.set(owner, [...lists]);
    // The desk dropped these requests. The new list asks again.
    return crates.map((c) =>
      c.owner === owner ? { ...c, loading: !c.loaded } : c,
    );
  }
  waiting.delete(owner);
  if (held) lists = held.concat(lists);
  const next = held || !offset ? others() : [...crates];
  const known = new Set(
    next.flatMap((c) => (c.owner === owner ? [c.key] : [])),
  );
  for (const item of lists) {
    if (known.has(item.key)) continue;
    known.add(item.key);
    next.push({
      ...item,
      name,
      owner,
      tracks: [],
      loading: false,
      loaded: false,
      revision,
    });
  }
  // The room's order, whoever sent a list last. A DJ's own order stays as sent.
  const order = [...people.keys()];
  return next.sort((a, b) => order.indexOf(a.owner) - order.indexOf(b.owner));
}
/** Room rows as the tree and the search name them. */
export const roomLists = (crates: Iterable<RoomSource>) =>
  Array.from(crates, (crate) => ({
    key: crate.source,
    folder: crate.folder ?? [],
    crate,
  }));
