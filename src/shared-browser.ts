import type { Role, Song } from "./api";
import { personKey } from "./source-sections.ts";
import type { SharedCrate, SharedIndex, SharedPage } from "./sharing";
import { computerList, isComputer } from "./computer-rows.ts";

// Keep provenance off local recordings, even if the same ID occurs in both
// libraries. Only a current row may resolve a drag on the desk.
const origins = new WeakMap<Song, { owner: Role; token: string }>();
const occurrences = new WeakMap<Song, { source: string; version: number }>();
export const roomOccurrence = (song: Song) => occurrences.get(song);
export const sharedOrigin = (song: Song) => origins.get(song);
/** Mark a row as one that this DJ in the room can supply. */
export function lent(row: Song, owner: Role, token = "") {
  origins.set(row, { owner, token });
  return row;
}
/** The files behind rows that their owner has read since, by the row's id. A
 * selected row and a loaded deck go on with the file. */
export const opened = new Map<string, string>();
export const fileOf = (id: string) => opened.get(id) ?? id;
export type RoomSource = SharedCrate & {
  source: string;
  items: Map<string, Song>;
};
/** A playlist somewhere else, as the tree and the search show it. Its owner is
 * a DJ in the room or one of the DJ's own computers. */
export type ElsewhereList = {
  owner: string;
  name: string;
  key: string;
  title: string;
  folder?: string[];
  offline?: boolean;
} & Partial<
  Pick<
    SharedCrate,
    | "preview"
    | "dj"
    | "download"
    | "contribute"
    | "organize"
    | "loaded"
    | "version"
  >
>;
export const roomSource = ({
  owner,
  key,
}: Pick<ElsewhereList, "owner" | "key">) =>
  isComputer(owner)
    ? computerList(owner, key)
    : "room:" + JSON.stringify([owner, key]);
export function roomBrowser(
  crates: SharedCrate[],
  local?: ReadonlyMap<string, Song>,
) {
  const sources = new Map<string, RoomSource>();
  const drops = new Map<string, Song>();
  for (const crate of crates) {
    const { owner, key } = crate;
    const source = roomSource(crate);
    const items = new Map<string, Song>();
    const from = { key: personKey(crate), name: crate.name, owner };
    const tracks = crate.tracks.map((t) => {
      const id = fileOf(t.id);
      const token = "room:" + JSON.stringify([owner, key, id]);
      const mine = t.supplier !== undefined ? local?.get(id) : undefined;
      const row =
        mine && !mine.remote && !mine.unavailable
          ? { ...mine, room_row: t.room_row, supplier: t.supplier, from }
          : lent(
              {
                ...t,
                id,
                remote: true,
                from,
                unavailable:
                  t.supplier === ""
                    ? "Waiting for a shared copy"
                    : crate.dj
                      ? t.unavailable
                      : "The owner has disabled deck loading",
              },
              t.supplier || owner,
              token,
            );
      occurrences.set(row, { source, version: crate.version });
      drops.set(token, row);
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
  { owner, offset, lists, more, revision: version }: SharedIndex,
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
  const before = new Map(
    crates.flatMap((c) => (c.owner === owner ? [[c.key, c.tracks]] : [])),
  );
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
      // Shown until this list has been read again.
      tracks: before.get(item.key) ?? [],
      coming: [],
      loading: false,
      loaded: false,
      revision,
      version,
    });
  }
  // The room's order, whoever sent a list last. A DJ's own order stays as sent.
  const order = [...people.keys()];
  return next.sort((a, b) => order.indexOf(a.owner) - order.indexOf(b.owner));
}
/** A list after one page of its tracks. The first shows at once, a long rest
 * in ever larger parts, as each drawing goes through every row. A list that
 * is read again stays as it was until it is complete. */
export function addPage(
  crates: SharedCrate[],
  { owner, key, tracks, more }: SharedPage,
): SharedCrate[] {
  const crate = crates.find((c) => c.owner === owner && c.key === key);
  if (!crate) return crates;
  for (const { seconds, ...track } of tracks)
    crate.coming.push({
      ...track,
      path: "",
      remote: true,
      ...(seconds && { meta: { TotalTime: String(seconds) } }),
    });
  const { coming } = crate;
  if (more && coming.length < 2 * crate.tracks.length) return crates;
  return crates.map((c) =>
    c === crate
      ? {
          ...c,
          loaded: !more,
          loading: more,
          tracks: more ? [...coming] : coming,
        }
      : c,
  );
}
/** Room rows as the tree and the search name them. */
export const roomLists = <T extends ElsewhereList>(crates: Iterable<T>) =>
  Array.from(crates, (crate) => ({
    key: roomSource(crate),
    folder: crate.folder ?? [],
    crate,
  }));
