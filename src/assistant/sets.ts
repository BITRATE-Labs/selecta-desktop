import { displayKey } from "../music.ts";
import { connections, edition, type Session } from "./rehearsals.ts";
import { keyWeight, recommend, type Group } from "../mix-marks.ts";
import { isFavorite, mixId } from "../favorite-mix.ts";
import { dropPairs } from "../drop-timing.ts";
import { landmarks } from "../smart-snap.ts";
import {
  recommendPlaylist,
  type PlaylistOptions,
} from "../playlist-recommendations.ts";
import type { Song } from "../library-data";
import {
  count,
  label,
  normalize,
  only,
  requireThat,
  seconds,
  word,
  type Args,
} from "./input.ts";
import {
  Directory,
  filters,
  filterTracks,
  page,
  playable,
  plays,
} from "./library.ts";

export type Taste = {
  groups: Group[];
  sessions?: readonly Session[];
  history?: PlaylistOptions["history"];
  played?: ReadonlySet<string>;
};
const wheel = (s: Song) => displayKey(s.key);
const recording = (s: Song) => s.recordingId ?? s.id;
function marked(source: Song, target: Song, groups: Group[]) {
  const pairs = [];
  for (const g of groups) {
    const a = g.find((p) => p.id === source.id),
      b = g.find((p) => p.id === target.id);
    if (a && b)
      pairs.push({
        source: seconds(a.at),
        target: seconds(b.at),
        sourceOffMaster: a.offMaster,
        targetOffMaster: b.offMaster,
        favorite: a.favorite,
      });
  }
  // Favorites always make it into the four.
  return pairs
    .sort((a, b) => Number(!!a.favorite) - Number(!!b.favorite))
    .slice(-4);
}
export function listMixes(dir: Directory, a: Args, groups: Group[]) {
  only(a, "action track favorite offset limit");
  requireThat(a.favorite == null || typeof a.favorite === "boolean");
  const track = a.track == null ? undefined : dir.track(a.track).id;
  const index = dir.read();
  const rows = groups.flatMap((mix) => {
    const points = mix.flatMap((p) => {
      const song = index.track(p.id);
      return song ? [{ song, p }] : [];
    });
    if (
      !points.length ||
      (track && !points.some(({ song }) => song.id === track)) ||
      (a.favorite != null && a.favorite !== isFavorite(mix))
    )
      return [];
    return [{ mix, points }];
  });
  const result = page(rows, a);
  return {
    ...result,
    rows: result.rows.map(({ mix, points }) => ({
      mix: dir.mixes.show(mixId(mix)),
      favorite: isFavorite(mix),
      when: mix[0].when && new Date(mix[0].when).toISOString(),
      tracks: points.map(({ song, p }) => ({
        ...dir.describe(song),
        at: seconds(p.at),
        offMaster: p.offMaster,
      })),
    })),
  };
}
function nextDrop(s: Song, after: number) {
  const points = landmarks(
    { marks: s.marks, length: Number.MAX_SAFE_INTEGER },
    s,
    true,
  );
  return points.find((p) => p.role === "drop" && p.at >= after)?.at;
}
// Keep recorded alignments separate from an inferred candidate. A copy can
// share a recommendation but an edit cannot inherit another file's times.
export function transitions(from: Song, to: Song, groups: Group[], after = 0) {
  const marks = marked(from, to, groups);
  const a = nextDrop(from, after),
    b = nextDrop(to, 0);
  return {
    mixMarks: marks.length ? marks : undefined,
    dropSuggestion:
      a != null && b != null
        ? { source: seconds(a), target: seconds(b) }
        : undefined,
  };
}
export function recommendTracks(
  dir: Directory,
  a: Args,
  taste: Taste,
  after = 0,
) {
  only(a, filters + " track offset limit exclude");
  const s = dir.track(a.track);
  const excluded = new Set(
    a.exclude ? dir.selection(a.exclude).map(recording) : [],
  );
  excluded.add(recording(s));
  const rows = filterTracks(dir.pool(a), a, taste).filter(
    (t) => playable(t) && !excluded.has(recording(t)),
  );
  const { groups, history, played } = taste;
  const picks = recommend(
    [...rows, s],
    [recording(s)],
    wheel(s),
    s.marks.bpm,
    s.artist,
    groups,
    wheel,
    dropPairs(s)
      .filter((p) => p.start >= after)
      .map((p) => p.beats),
    undefined,
    played,
    s.meta?.Genre,
    history?.pairs,
  );
  const result = page(
    picks.rows.filter((t) => !excluded.has(recording(t))),
    a,
    24,
  );
  return {
    ...result,
    source: dir.describe(s),
    rows: result.rows.map((t) => ({
      ...dir.describe(t),
      reason: label(picks.reasons.get(t.id), 180) || "Musical fit",
      ...transitions(s, t, groups, after),
    })),
  };
}

function distinct(rows: Song[]) {
  const seen = new Set<string>();
  return rows.filter((s) => {
    const id = recording(s);
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

// The playlist search relates candidates to any seed. When sequencing, weigh
// evidence specifically for the two tracks that would play next to each other.
function partners(source: Song | undefined, taste: Taste) {
  if (!source) return () => 0;
  const marks = new Set<string>();
  for (const group of taste.groups)
    if (group.some((p) => p.id === source.id && !p.offMaster))
      for (const point of group) if (!point.offMaster) marks.add(point.id);
  const id = recording(source);
  const live = taste.history?.livePairs?.get(id);
  const practiced = taste.history?.practicePairs?.get(id);
  return (target: Song) => {
    if (marks.has(target.id)) return 90;
    const partner = recording(target);
    return Math.min(
      55,
      24 * Math.log2(1 + (live?.get(partner) ?? 0)) +
        12 * Math.log2(1 + (practiced?.get(partner) ?? 0)),
    );
  };
}

// Alternate the requested anchors with compatible neighbours.
function sequenceDraft(
  main: Song[],
  remaining: Song[],
  size: number,
  taste: Taste,
  links: ReturnType<typeof connections>,
) {
  const goal = main.length;
  const evidence = (t: Song) => links.get(recording(t));
  const stack: Song[] = [];
  let usedAnchors = 0;
  for (let i = 0; i < size && (main.length || remaining.length); i++) {
    const last = stack.at(-1);
    const paired = partners(last, taste);
    const follows = last && evidence(last)?.next;
    // Keep the theme distributed, but let a recorded pairing or a familiar
    // run of tracks move an anchor a place or two in either direction.
    const target = (i * goal) / size;
    function value(t: Song, isAnchor: boolean) {
      if (!last) return isAnchor ? 1 : 0;
      const delta = Math.abs(t.marks.bpm - last.marks.bpm);
      const fit = keyWeight(wheel(t), wheel(last)) - Math.min(70, delta * 4);
      const repeat = t.artist && t.artist === last.artist ? 20 : 0;
      const recent = follows?.get(recording(t));
      const sequence = recent ? 18 + 28 * recent : 0;
      const balance = isAnchor ? 35 * (target - usedAnchors) : 0;
      return fit - repeat + paired(t) + sequence + balance;
    }
    let best = -Infinity,
      index = 0,
      chosen = main;
    for (const options of [main, remaining])
      for (let j = 0; j < options.length; j++) {
        const total = value(options[j], options === main);
        if (total > best) {
          best = total;
          index = j;
          chosen = options;
        }
      }
    stack.push(...chosen.splice(index, 1));
    if (chosen === main) usedAnchors++;
  }
  return stack;
}

// Rank connections and familiar tracks without relaxing the DJ's filters.
export function buildSet(dir: Directory, a: Args, taste: Taste) {
  only(a, filters + " theme seeds exclude count");
  const size = count(a.count, 1, 100);
  const skip = new Set(
    a.exclude ? dir.selection(a.exclude).map(recording) : [],
  );
  const pool = distinct(
    filterTracks(dir.pool(a), a, taste).filter(
      (t) => playable(t) && !skip.has(recording(t)),
    ),
  );
  const theme = a.theme ? word(a.theme) : "";
  const selected = a.seeds
    ? new Set(dir.selection(a.seeds).map(recording))
    : undefined;
  const anchors = selected
    ? pool.filter((t) => selected.has(recording(t)))
    : theme
      ? filterTracks(pool, { query: theme })
      : [];
  requireThat(
    anchors.length,
    "Choose matching playable seeds, a track title or an artist for the theme.",
  );
  const primary = new Set(anchors.map(recording));
  const links = connections(dir, taste.sessions ?? [], pool, primary, theme);
  const evidence = (t: Song) => links.get(recording(t));
  const match = normalize(theme);
  function support(t: Song) {
    const row = evidence(t);
    return (
      4 * Math.log2(1 + plays(t)) +
      12 * Math.log2(1 + (row?.weight ?? 0)) +
      (row?.playlist ? 16 : 0)
    );
  }
  const used = new Set<string>();
  function rank(rows: Song[], score: (song: Song, i: number) => number) {
    const picks = [];
    const ranked = rows.map((song, i) => ({ song, value: score(song, i) }));
    ranked.sort((s, t) => t.value - s.value);
    for (const { song } of ranked) {
      const key = edition(song);
      if (key && used.has(key)) continue;
      if (key) used.add(key);
      picks.push(song);
      if (picks.length >= size) break;
    }
    return picks;
  }
  const main = rank(
    anchors,
    (t) => support(t) + (match && normalize(t.artist).includes(match) ? 4 : 0),
  );
  const picks = recommendPlaylist(pool, main.slice(0, 32), taste);
  const remaining = rank(
    picks.rows.filter((s) => !primary.has(recording(s))),
    (s, i) => {
      const badge = picks.badges.get(s.id);
      const known =
        badge === "marked" || badge === "favorite"
          ? 80
          : badge === "livePair"
            ? 36
            : 0;
      return support(s) + known - 2 * Math.log2(1 + i);
    },
  );
  const goal = Math.min(
    main.length,
    Math.max(
      selected ? selected.size : Math.ceil(size / 3),
      size - remaining.length,
    ),
  );
  // Pick the music first. Otherwise a long run in one key can push the
  // strongest rehearsed tracks out of the draft altogether.
  main.length = goal;
  remaining.length = Math.min(remaining.length, size - goal);
  const stack = sequenceDraft(main, remaining, size, taste, links);
  return {
    requested: size,
    playablePool: pool.length,
    count: stack.length,
    rows: stack.map((t, i) => ({
      ...dir.describe(t),
      reason: primary.has(recording(t))
        ? "Theme track"
        : label(picks.reasons.get(t.id), 110),
      loadDays: evidence(t)?.days || undefined,
      loadedNearTheme: !!evidence(t)?.near || undefined,
      inThemePlaylist: evidence(t)?.playlist || undefined,
      mixMarks: i
        ? transitions(stack[i - 1], t, taste.groups).mixMarks
        : undefined,
    })),
  };
}
