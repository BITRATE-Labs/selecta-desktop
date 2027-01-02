// The rules of the playlist source row. No DOM, so node tests import it.
import type { Role } from "./api";
import { isComputer } from "./computer-rows.ts";

export type Source = {
  key: string;
  name: string;
  count?: number;
  owner?: Role;
  /** The linked library that always stays in view. */
  main?: boolean;
  /** A computer that can't be reached now. */
  offline?: boolean;
};
type Someone = { owner: Role; name: string };
const person = "room-dj:";
/** With the name, so the next DJ in the same place is somebody else. A
 * computer of the DJ's own stays the same one. */
export const personKey = ({ owner, name }: { owner: string; name: string }) =>
  isComputer(owner) ? owner : person + owner + ":" + name;
export const beatportSource: Source = { key: "beatport", name: "Beatport" };
export const folderSource: Source = { key: "paths", name: "Folders" };

/** Every source there is, in the order of the row. */
export function listSources(there: {
  own: number;
  people: (Someone & { count: number })[];
  /** Rekordbox first. */
  links: { key: string; name: string; count: number }[];
  beatport?: number;
  computers: { key: string; name: string; count: number; offline?: boolean }[];
  folders: boolean;
  /** Friends with something to browse. */
  friends?: number;
}): Source[] {
  const [main, ...others] = there.links.map((link, i) => ({
    ...link,
    main: !i,
  }));
  const out: (Source | false | undefined)[] = [
    { key: "you", name: "Selecta", count: there.own },
    ...there.people.map((p) => ({ ...p, key: personKey(p) })),
    main,
    there.beatport !== undefined && {
      ...beatportSource,
      count: there.beatport,
    },
    ...others,
    !!there.friends && {
      key: "friends",
      name: "Friends",
      count: there.friends,
    },
    ...there.computers,
    there.folders && folderSource,
  ];
  return out.filter((s) => !!s);
}
/** People in the order they came, so nobody new moves the ones before. */
export function arrivals<T>(last: T[], now: T[]) {
  const next = last.filter((p) => now.includes(p));
  next.push(...now.filter((p) => !last.includes(p)));
  return next.length === last.length && next.every((p, i) => p === last[i])
    ? last
    : next;
}
/** What fits on one line. Below about 125 px the row takes a second one. */
export function fitRow(sources: Source[], chosen: string, space: number) {
  const size = space < 170 ? 18 : 22;
  const more = size + 4;
  const hidden = new Set<Source>();
  const width = () =>
    (sources.length - hidden.size) * size + (hidden.size ? more : 0);
  const spare = sources
    .filter((s) => !["you", chosen].includes(s.key) && !s.main)
    .reverse();
  for (const source of [
    ...spare.filter((s) => s.owner),
    ...spare.filter((s) => !s.owner),
  ]) {
    if (width() <= space) break;
    hidden.add(source);
  }
  return {
    shown: sources.filter((s) => !hidden.has(s)),
    hidden: sources.filter((s) => hidden.has(s)),
    size,
    width: width(),
  };
}
/** The source beside this one, round the ends as in Ctrl+K. */
export const beside = (keys: string[], from: string, by: number) =>
  keys[(keys.indexOf(from) + by + keys.length) % keys.length];

type Row = { kind: string; key: string; depth: number };
/** A source's rows without the folders that hold all of it. Lists that stand
 * for the whole library may be beside them. */
export function flat<T extends Row>(
  build: (folds: ReadonlyMap<string, boolean>) => T[],
  folds: ReadonlyMap<string, boolean>,
  whole: (row: T) => boolean = () => false,
): T[] {
  const open = new Map(folds);
  const wrappers = new Set<string>();
  for (;;) {
    const all = build(open);
    const rows = all.flatMap((r) =>
      wrappers.has(r.key)
        ? []
        : [{ ...r, depth: Math.max(0, r.depth - wrappers.size) }],
    );
    const top = rows.filter((r) => !r.depth && !whole(r));
    // An empty folder is all there is to show.
    if (top.length !== 1 || top[0].kind !== "branch") return rows;
    const { key } = top[0];
    open.set(key, true);
    if (build(open).length === all.length && !rows.some((r) => r.depth))
      return rows;
    wrappers.add(key);
  }
}
