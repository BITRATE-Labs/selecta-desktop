import type { Song } from "../library-data";
import {
  count,
  hz,
  label,
  oneOf,
  only,
  requireThat,
  seconds,
  word,
  type Args,
} from "./input.ts";
import { type Directory, playable, page } from "./library.ts";
import { type Taste, buildSet } from "./sets.ts";
import type { Style } from "./mix-plan.ts";

export const recording = (s: Song) => s.recordingId ?? s.id;
export const minimumSeconds = 30;
export function longEnough(s: Song) {
  const seconds = Number(s.meta?.TotalTime);
  return !(seconds > 0) || seconds >= minimumSeconds;
}
export type Pick = {
  id: string;
  reason: string;
  loadDays?: number;
  fixed?: boolean;
};
export type Direction = {
  minutes: number;
  intent: string;
  bars: number;
  transition: Style;
};
export type Crate = Direction & {
  queue: Pick[];
  ordered: boolean;
  theme?: string;
};

export function direction(a: Args, previous?: Direction): Direction {
  return {
    minutes: count(a.minutes ?? previous?.minutes ?? 60, 1, 180),
    intent:
      a.intent == null
        ? (previous?.intent ?? "")
        : label(word(a.intent, 420), 420),
    bars: count(a.bars ?? previous?.bars ?? 8, 2, 32),
    transition: oneOf(a.transition ?? previous?.transition ?? "bass_swap", [
      "blend",
      "bass_swap",
    ]),
  };
}
function unique(dir: Directory, picks: Pick[], seen: Set<string>) {
  return picks.filter((p) => {
    const t = dir.read().track(p.id);
    if (!t || !playable(t) || !longEnough(t) || seen.has(recording(t)))
      return false;
    seen.add(recording(t));
    return true;
  });
}
export function dig(
  dir: Directory,
  a: Args,
  taste: Taste,
  source?: Song,
): Crate {
  only(
    a,
    "action minutes theme seeds playlist tracks intent bars transition sourceDeck targetDeck",
  );
  const plan = direction(a);
  const ordered = a.tracks != null || (a.theme == null && a.seeds == null);
  const seen = new Set<string>(source ? [recording(source)] : []);
  let picks: Pick[];
  if (a.tracks != null) {
    requireThat(
      a.theme == null && a.seeds == null && a.playlist == null,
      "Use either a track order or a crate search.",
    );
    const selected = dir.selection(a.tracks);
    requireThat(
      selected.every(playable),
      "Use playable local tracks for a live set.",
    );
    picks = selected.map((t) => ({ id: t.id, reason: "Requested order" }));
  } else if (ordered) {
    requireThat(a.playlist != null, "Choose a playlist, a theme or tracks.");
    picks = dir
      .pool({ playlist: a.playlist })
      .map((t) => ({ id: t.id, reason: "Playlist order" }));
  } else {
    const { theme, seeds, playlist } = a;
    // Include reserves for short intros, early mixes and missing copies.
    const size = Math.min(100, Math.max(8, Math.ceil(plan.minutes * 0.9) + 4));
    const draft = buildSet(dir, { theme, seeds, playlist, count: size }, taste);
    picks = draft.rows.map((row) => ({
      id: dir.track(row.id).id,
      reason: row.reason || "Musical fit",
      loadDays: row.loadDays,
    }));
    const played = taste.played;
    if (played) {
      const heard = (p: Pick) =>
        played.has(p.id) || played.has(recording(dir.read().track(p.id)!));
      picks = picks.filter((p) => !heard(p));
    }
  }
  const queue = unique(dir, picks, seen).slice(0, 150);
  requireThat(
    queue.length,
    "Choose new local tracks with at least 30 seconds for mixing.",
  );
  return {
    ...plan,
    theme: a.theme == null ? undefined : label(word(a.theme)),
    queue,
    ordered,
  };
}
export function editCrate(
  dir: Directory,
  a: Args,
  crate: Crate,
  used: ReadonlySet<string>,
  elapsed: number,
) {
  const current = crate.queue;
  const queue = [...current];
  const limit = queue.length;
  if (a.action === "steer") {
    only(a, "action minutes intent bars transition");
    requireThat(Object.keys(a).length > 1);
    const next = direction(a, crate);
    requireThat(
      next.minutes * 60 >= elapsed + 20,
      "Leave at least 20 seconds for the finish.",
    );
    return { ...crate, ...next };
  }
  if (a.action === "insert") {
    only(a, "action tracks position");
    const at = count(a.position ?? 1, 1, limit + 1) - 1;
    const rows = dir.selection(a.tracks);
    requireThat(
      limit + rows.length <= 150,
      "Keep at most 150 upcoming tracks.",
    );
    const seen = new Set(used);
    for (const existing of queue) {
      const t = dir.read().track(existing.id);
      if (t) seen.add(recording(t));
    }
    const add = unique(
      dir,
      rows.map((t) => ({ id: t.id, fixed: true, reason: "DJ request" })),
      seen,
    );
    requireThat(
      add.length === rows.length,
      "Choose new playable tracks of at least 30 seconds. Move an existing pick instead of adding it twice.",
    );
    queue.splice(at, 0, ...add);
  } else if (a.action === "remove") {
    only(a, "action position");
    queue.splice(count(a.position, 1, limit) - 1, 1);
  } else {
    only(a, "action from to");
    requireThat(a.action === "move");
    const from = count(a.from, 1, limit) - 1,
      to = count(a.to, 1, limit) - 1;
    const [entry] = queue.splice(from, 1);
    queue.splice(to, 0, { ...entry, fixed: true });
  }
  return { ...crate, queue };
}
export function upcoming(dir: Directory, crate: Crate, a: Args) {
  const selected = page(crate.queue, a, 24);
  return {
    ...selected,
    rows: selected.rows.map((p, i) => {
      const song = dir.read().track(p.id);
      const position = i + selected.offset + 1;
      return song
        ? {
            position,
            ...dir.describe(song),
            reason: p.reason,
            loadDays: p.loadDays,
          }
        : { position, unavailable: true };
    }),
  };
}

type Visit = { start: number; end: number };
type Heard = {
  id: string;
  first: number;
  last: number;
  frames: number;
  visits: number;
  passages: Visit[];
};

function recordPosition(
  info: Heard,
  pos: number,
  entered: boolean,
  delta: number,
) {
  const last = info.passages.at(-1);
  if (
    entered ||
    !last ||
    pos < last.end ||
    pos - last.end > delta * 2 + hz / 8
  ) {
    info.passages.push({ start: pos, end: pos });
    if (info.passages.length > 4) info.passages.shift();
  } else last.end = pos;
}
// A master visit is timed on the desk clock. The same recording counts only
// once per sample even if two decks double it. Session history stays bounded.
export class SetLog {
  private last?: number;
  private active = new Map<string, string>();
  private rows = new Map<string, Heard>();
  private origin?: number;
  elapsed = 0;
  update(
    at: number,
    songs: Song[],
    positions: ReadonlyMap<string, number> = new Map(),
  ) {
    this.origin ??= at;
    requireThat(at >= (this.last ?? at), "The playback clock restarted.");
    const delta = at - (this.last ?? at);
    this.elapsed = (at - this.origin) / hz;
    for (const key of this.active.keys()) {
      const info = this.rows.get(key);
      if (info) {
        info.frames += delta;
        info.last = this.elapsed;
      }
    }
    const next = new Map(songs.map((s) => [recording(s), s.id]));
    for (const [key, id] of next) {
      const info: Heard = this.rows.get(key) ?? {
        id,
        frames: 0,
        first: this.elapsed,
        last: this.elapsed,
        visits: 0,
        passages: [],
      };
      const entered = !this.active.has(key);
      if (entered) info.visits++;
      const pos = positions.get(id);
      if (pos != null) recordPosition(info, pos, entered, delta);
      this.rows.set(key, info);
    }
    while (this.rows.size > 512)
      this.rows.delete(this.rows.keys().next().value!);
    this.active = next;
    this.last = at;
  }
  get size() {
    return this.rows.size;
  }
  get used() {
    return new Set(this.rows.keys());
  }
  history(dir: Directory, args: Args) {
    only(args, "action track limit offset");
    const match =
      args.track != null ? recording(dir.track(args.track)) : undefined;
    const found = [...this.rows]
      .filter(([key]) => match == null || key === match)
      .map(([, row]) => row)
      .sort((a, b) => b.last - a.last);
    const selected = page(found, args, 20);
    const rows = selected.rows.flatMap((row) => {
      const song = dir.read().track(row.id);
      if (!song) return [];
      const { id, title, artist } = dir.describe(song);
      return [
        {
          id,
          title,
          artist,
          firstAt: Math.round(row.first),
          lastAt: Math.round(row.last),
          heardSeconds: seconds(row.frames),
          visits: row.visits,
          sourceRanges: row.passages.map((p) => [
            seconds(p.start),
            seconds(p.end),
          ]),
        },
      ];
    });
    return { ...selected, rows };
  }
  recent(dir: Directory, limit = 6) {
    return this.history(dir, { limit }).rows;
  }
}
