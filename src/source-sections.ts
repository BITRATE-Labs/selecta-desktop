// The rules of the playlist source row. No DOM, so node tests import it.
import type { Role } from "./api";

export type Source = {
  key: string;
  name: string;
  count?: number;
  owner?: Role;
  /** The linked library that always stays in view. */
  main?: boolean;
};
type Someone = { owner: Role; name: string };
const person = "room-dj:";
/** With the name, so the next DJ in the same place is somebody else. */
export const personKey = ({ owner, name }: Someone) =>
  person + owner + ":" + name;
export const everything: Source = { key: "", name: "All playlists" };

/** Every source there is, in the order of the row. */
export function listSources(there: {
  own: number;
  people: (Someone & { count: number })[];
  /** Rekordbox first. */
  links: { key: string; name: string; count: number }[];
  beatport?: number;
  computers: number;
  folders: boolean;
}): Source[] {
  const [main, ...others] = there.links.map((link, i) => ({
    ...link,
    main: !i,
  }));
  const out: (Source | false | undefined)[] = [
    !!there.own && { key: "you", name: "My playlists", count: there.own },
    ...there.people.map((p) => ({ ...p, key: personKey(p) })),
    main,
    there.beatport !== undefined && {
      key: "beatport",
      name: "Beatport",
      count: there.beatport,
    },
    ...others,
    !!there.computers && {
      key: "computers",
      name: "My computers",
      count: there.computers,
    },
    there.folders && { key: "paths", name: "Folders" },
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
  const all = size + 5,
    more = size + 4;
  const hidden = new Set<Source>();
  const width = () =>
    all + (sources.length - 1 - hidden.size) * size + (hidden.size ? more : 0);
  const spare = sources
    .filter((s) => !["", "you", chosen].includes(s.key) && !s.main)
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
/** The name of the chosen person, if they are no longer there. */
export const whoLeft = (chosen: string, sources: Source[]) =>
  chosen.startsWith(person) && !sources.some((s) => s.key === chosen)
    ? chosen.slice(chosen.indexOf(":", person.length) + 1)
    : undefined;
/** The source to keep for the next start. Nobody from this room is in it. */
export const forget = (chosen: unknown) =>
  typeof chosen === "string" && !chosen.startsWith(person) ? chosen : "";
/** The source beside this one, round the ends as in Ctrl+K. */
export const beside = (keys: string[], from: string, by: number) =>
  keys[(keys.indexOf(from) + by + keys.length) % keys.length];

type Row = { kind: string; key: string; depth: number; open?: boolean };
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
/** A few rows of a source for the view of everything. Folders stay closed. */
export const short = <T extends Row>(rows: T[], most = 3) =>
  rows
    .filter((r) => !r.depth && r.kind !== "missing")
    .slice(0, most)
    .map((r) => (r.open ? { ...r, open: false } : r));
