import { normalize } from "./input.ts";
import { creditOf } from "../display-credits.ts";
import { shownTitle } from "../track-columns.ts";
import type { Song } from "../library-data";
import { playable, type Directory } from "./library.ts";

// Use a credit only to diversify a draft or count load evidence. Never
// substitute files for playback, saved marks, edits or ownership.
export function edition(song: Song) {
  const credit = creditOf(song);
  const mix = shownTitle({ title: credit.title, meta: song.meta });
  const split = /^(.+?)\s+-\s+(.+)$/.exec(mix);
  const artist = normalize(credit.artist || split?.[1] || "");
  const title = normalize(
    split && normalize(split[1]) === artist ? split[2] : mix,
  );
  if (artist && title)
    return artist + "/" + title.replace(/ original mix$/, "");
}

const beatportId = (song: Song) => song.beatport?.id ?? song.meta?.BeatportID;
function localMatch(pool: Song[]) {
  const catalog = new Map<string, Song | null>();
  const credits = new Map<string, Song | null>();
  function add(map: typeof catalog, key: string | undefined, song: Song) {
    if (key) map.set(key, map.has(key) ? null : song);
  }
  for (const song of pool) {
    add(catalog, beatportId(song), song);
    add(credits, edition(song), song);
  }
  return (ref: Song) => {
    const id = beatportId(ref);
    if (id && catalog.has(id)) return catalog.get(id);
    const track = credits.get(edition(ref) ?? "");
    if (!track) return;
    const other = beatportId(track);
    if (id && other && id !== other) return;
    if (
      ref.tagged &&
      track.tagged &&
      Math.abs(track.marks.bpm - ref.marks.bpm) <= 1
    )
      return track;
  };
}

// A load is evidence of interest, not proof that a mix went live.
export type Session = { started: number; ids: readonly (string | null)[] };

type Evidence = {
  days: number;
  near: number;
  weight: number;
  playlist: boolean;
  next: Map<string, number>;
};

type Item = (id: string) => Evidence;
type Resolve = (id: string | null) => string | undefined;
function themeLists(
  index: ReturnType<Directory["read"]>,
  theme: string,
  anchors: ReadonlySet<string>,
  resolve: Resolve,
  item: Item,
) {
  const match = normalize(theme);
  if (!match) return;
  for (const list of index.lists) {
    if (!normalize(list.name).includes(match)) continue;
    const ids = new Set(list.ids.map(resolve));
    if (!ids.size || ![...ids].some((id) => id && anchors.has(id))) continue;
    for (const id of ids) if (id) item(id).playlist = true;
  }
}
function nearby(
  order: ReturnType<Resolve>[],
  i: number,
  anchors: ReadonlySet<string>,
) {
  const id = order[i];
  let near = 0;
  for (let j = Math.max(i - 3, 0); j <= i + 3 && j < order.length; j++) {
    const other = order[j];
    if (other && other !== id && anchors.has(other))
      near += 1 / Math.abs(i - j);
  }
  return near;
}
function recordRun(
  order: ReturnType<Resolve>[],
  anchors: ReadonlySet<string>,
  item: Item,
  support: Map<string, number>,
  recent: number,
) {
  const focus = new Set(order.filter((id) => id && anchors.has(id)));
  for (let i = 0; i < order.length; i++) {
    const id = order[i];
    if (!id) continue;
    const row = item(id);
    const near = nearby(order, i, anchors);
    const strength =
      recent * (1 + Math.min(3, focus.size) + Math.min(3, 2 * near));
    support.set(id, Math.max(support.get(id) ?? 0, strength));
    if (near) row.near = Math.max(row.near, recent);
    const next = order[i + 1];
    if (next && next !== id)
      row.next.set(next, Math.max(row.next.get(next) ?? 0, recent));
  }
}
// Only count songs the DJ can currently see. Leave holes for unavailable
// rows so removing one cannot manufacture a transition between its neighbours.
export function connections(
  dir: Directory,
  sessions: readonly Session[],
  pool: Song[],
  anchors: ReadonlySet<string>,
  theme: string,
) {
  const index = dir.read();
  const evidence = new Map<string, Evidence>();
  function item(id: string) {
    let v = evidence.get(id);
    if (!v) {
      v = { days: 0, near: 0, weight: 0, playlist: false, next: new Map() };
      evidence.set(id, v);
    }
    return v;
  }
  let matchReference: ReturnType<typeof localMatch> | undefined;
  function resolve(id: string | null) {
    const row = id && index.track(id);
    if (!row) return;
    const song = playable(row)
      ? row
      : (matchReference ??= localMatch(pool))(row);
    return song?.recordingId ?? song?.id;
  }
  themeLists(index, theme, anchors, resolve, item);
  const day = 86_400_000;
  const latest = sessions.reduce(
    (n, s) => (Number.isFinite(s.started) ? Math.max(n, s.started) : n),
    0,
  );
  const dates = new Map<number, Map<string, number>>();
  for (const { started, ids } of sessions) {
    if (!Number.isFinite(started) || ids.length < 2) continue;
    const order = ids.map(resolve);
    const date = Math.floor(started / day);
    const support = dates.get(date) ?? new Map<string, number>();
    dates.set(date, support);
    const recent = 2 ** ((started - latest) / (14 * day));
    recordRun(order, anchors, item, support, recent);
  }
  // Replaying a short loop all afternoon gets one vote for that day.
  for (const support of dates.values())
    for (const [id, strength] of support) {
      const row = item(id);
      row.days++;
      row.weight += strength;
    }
  return evidence;
}
