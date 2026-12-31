import { energyFit, indirectPairs } from "./pair-network.ts";
import { artistNetwork, localCredit } from "./artist-network.ts";
import type { Song } from "./api";
import type { Badge, HistoryFilter, KeyMode } from "./discovery";
import { genres, keyWeight, type Group } from "./mix-marks.ts";
import { displayKey, tempo } from "./music.ts";
import { recording, recordingPath } from "./recording-copies.ts";
import type { recordingHistory } from "./set-history";

export type PlaylistOptions = {
  hidden?: { has(song: Song): boolean };
  bindings?: Record<string, { id: string }>;
  beatport?: ReadonlyMap<string, Pick<Song, "id">>;
  groups?: readonly Group[];
  history?: ReturnType<typeof recordingHistory>;
  filter?: HistoryFilter;
  keyMode?: KeyMode;
};

type Songs = Map<string, Song>;
type Identity = (id: string) => string;

function recordingKey(song: Song) {
  if (song.title && song.artist) return recording(song);
}

// A playlist keeps individual occurrences, including alternate encodes that
// the collection has already collapsed. Apply its same identity rules here.
function identities(
  rows: readonly Song[],
  seeds: readonly Song[],
  options: PlaylistOptions,
) {
  const { bindings, beatport } = options;
  const aliases = new Map<string, string>();
  const copies = new Map<string, string>();
  const hidden = new Set<string>();
  function file(id: string) {
    const provider = /^(?:bp:|ref:beatport:)(\d+)$/.exec(id)?.[1];
    const row = provider
      ? (beatport?.get(provider)?.id ?? "bp:" + provider)
      : id;
    return bindings?.[row]?.id ?? row;
  }
  function remember(song: Song) {
    const id = file(song.recordingId ?? song.fileId ?? song.id);
    const path = recordingPath(song);
    const key = recordingKey(song);
    const canonical =
      aliases.get(id) ??
      (path && copies.get(path)) ??
      (key && copies.get(key)) ??
      id;
    if (path) copies.set(path, canonical);
    if (key) copies.set(key, canonical);
    if (id !== canonical) aliases.set(id, canonical);
    if (song.id !== canonical) aliases.set(song.id, canonical);
    if (options.hidden?.has(song)) hidden.add(canonical);
  }
  seeds.forEach(remember);
  rows.forEach(remember);
  function identity(id: string) {
    const key = file(id);
    return aliases.get(id) ?? aliases.get(key) ?? key;
  }
  return { identity, hidden };
}

function distinct(
  songs: readonly Song[],
  { identity, hidden }: ReturnType<typeof identities>,
  candidates: boolean,
) {
  const result: Songs = new Map();
  for (const song of songs) {
    const id = identity(song.id);
    if (!id || hidden.has(id) || (candidates && song.unavailable)) continue;
    const old = result.get(id);
    if (
      !old ||
      (!song.unavailable &&
        (old.unavailable || (song.id === id && old.id !== id)))
    )
      result.set(id, song);
  }
  return result;
}

// A mark may contain several decks. Only count each audible playlist partner
// once across all cues, including repeated marks of the same passage.
function markedPartners(
  seeds: Songs,
  file: Identity,
  groups: readonly Group[] = [],
) {
  const marked = new Map<string, Map<Song, boolean>>();
  for (const group of groups) {
    const favorite = group.some((p) => p.favorite);
    const ids = group.filter((p) => !p.offMaster).map((p) => file(p.id));
    const partners = ids.flatMap((id) => seeds.get(id) ?? []);
    if (!partners.length) continue;
    for (const id of ids) {
      if (seeds.has(id)) continue;
      const known = marked.get(id) ?? new Map<Song, boolean>();
      for (const song of partners)
        known.set(song, favorite || !!known.get(song));
      marked.set(id, known);
    }
  }
  return marked;
}

type Pairs = { live?: Song; recorded?: Song; practiced?: Song };

function connections(
  seeds: Songs,
  file: Identity,
  { history, filter }: PlaylistOptions,
) {
  const map = new Map<string, Pairs>();
  function link(kind: keyof Pairs, seed: Song | undefined, id: string) {
    if (!seed || seeds.has(id)) return;
    const known = map.get(id) ?? {};
    if (!known[kind] || seed.id < known[kind].id) known[kind] = seed;
    map.set(id, known);
  }
  for (const [a, b] of history?.pairs ?? []) {
    link("recorded", seeds.get(file(a)), file(b));
    link("recorded", seeds.get(file(b)), file(a));
  }
  function addPairs(
    kind: "live" | "practiced",
    pairs?: Map<string, Map<string, number>>,
  ) {
    for (const [id, partners] of pairs ?? []) {
      const seed = seeds.get(file(id));
      if (!seed) continue;
      for (const partner of partners.keys()) link(kind, seed, file(partner));
    }
  }
  addPairs("live", history?.livePairs);
  addPairs("practiced", history?.practicePairs);
  const performed = new Set(
    filter === "unplayed" ? Array.from(history?.performed ?? [], file) : [],
  );
  return (id: string) => {
    const pair = map.get(id) ?? {};
    if (performed.has(id)) return;
    if (filter === "livePair" && !pair.live) return;
    if (filter === "newPair" && pair.live) return;
    if (filter === "practicedPair" && (pair.live || !pair.practiced)) return;
    return pair;
  };
}

function taggedBpm(song: Song) {
  const value = song.marks?.bpm;
  return song.tagged !== false && value >= 30 && value <= 360 ? value : 0;
}

const wheel = Array.from({ length: 12 }, (_, i) => [
  i + 1 + "A",
  i + 1 + "B",
]).flat();
const related = new Map(
  wheel.map((key) => [
    key,
    wheel.flatMap((other) => {
      const weight = keyWeight(other, key);
      return weight ? [{ key: other, weight }] : [];
    }),
  ]),
);
const keyNames = new Map([
  [40, "Same key"],
  [34, "Parallel key"],
  [30, "Relative key"],
  [25, "Adjacent key"],
]);

function harmonies(key: string, mode: KeyMode = "normal") {
  const equal = mode === "paired" || key.endsWith(mode);
  const keys = [{ key: "", weight: 0, reason: "" }];
  for (const match of related.get(key) ?? []) {
    const weight =
      match.weight >= 34 && mode !== "normal"
        ? equal
          ? 40
          : 34
        : match.weight;
    keys.push({
      key: match.key,
      weight: weight * 0.7,
      reason: keyNames.get(match.weight)!,
    });
  }
  return keys;
}

function tags(song: Song) {
  const tags = [{ token: "", reason: "", weight: 0 }];
  const seen = new Set<string>();
  function add(text: string) {
    const name = text.trim().normalize("NFC").toLowerCase();
    if (
      !name ||
      /^(?:unknown(?: artist| genre)?|various artists|n\/a|beatport|soundcloud|-)$/.test(
        name,
      )
    )
      return;
    if (seen.has(name)) return;
    seen.add(name);
    tags.push({ token: name, reason: text, weight: 21 });
  }
  for (const tag of song.tagGroups ?? []) add(tag.name);
  for (const genre of genres(song.meta?.Genre)) add(genre);
  return tags;
}

type Point = { song: Song; bpm: number };

// Keep tempo, key and tags together on real tracks. Separate histograms could
// invent a match between the tempo of one genre and the keys of another.
function indexSeeds(seeds: Songs) {
  const index = new Map<string, Point[]>();
  const points = Array.from(seeds.values(), (song) => ({
    song,
    bpm: taggedBpm(song),
  }));
  points.sort((a, b) => a.bpm - b.bpm || a.song.id.localeCompare(b.song.id));
  function add(name: string, point: Point) {
    const group = index.get(name);
    if (group) group.push(point);
    else index.set(name, [point]);
  }
  for (const point of points) {
    const key = displayKey(point.song.key ?? "");
    for (const { token } of tags(point.song)) {
      add("/" + token, point);
      if (related.has(key)) add(key + "/" + token, point);
    }
  }
  return index;
}

function lowerBound(group: Point[], bpm: number) {
  let low = 0,
    high = group.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (group[mid].bpm < bpm) low = mid + 1;
    else high = mid;
  }
  return low;
}

// A few independent matches help. A large cluster must still leave room for
// strong matches from the smaller parts of a mixed playlist.
function support(count: number) {
  return 4 * Math.log2(Math.min(8, count));
}

function nearby(group: Point[], bpm: number) {
  const first = group[0];
  if (!bpm)
    return {
      seed: first.song,
      score: support(group.length),
      count: group.length,
      factor: 0,
    };
  let best;
  for (const factor of [1, 2, 0.5]) {
    const target = bpm / factor;
    const low = lowerBound(group, target / 1.06);
    const high = lowerBound(group, target / 0.94 + 1e-9);
    if (low === high) continue;
    const right = Math.min(high - 1, lowerBound(group, target));
    const left = Math.max(low, right - 1);
    const delta = (i: number) => Math.abs(target / group[i].bpm - 1);
    const i = delta(left) < delta(right) ? left : right;
    const count = high - low;
    const score = (factor === 1 ? 32 : 27) - 200 * delta(i) + support(count);
    if (!best || score > best.score)
      best = { seed: group[i].song, score, count, factor };
  }
  if (best || first.bpm) return best;
  const count = lowerBound(group, 1);
  return { seed: first.song, score: support(count), count, factor: 0 };
}

function tagFit(
  index: Map<string, Point[]>,
  bpm: number,
  keys: ReturnType<typeof harmonies>,
  tag: ReturnType<typeof tags>[number],
) {
  let best;
  let compatible = 0;
  for (const pitch of keys) {
    const group = index.get(pitch.key + "/" + tag.token);
    if (!group) continue;
    const hit = nearby(group, bpm);
    if (!hit || !(hit.factor || pitch.weight || tag.weight)) continue;
    if (pitch.weight) compatible += hit.count;
    const score = hit.score + pitch.weight + tag.weight;
    if (!best || score > best.score)
      best = { ...hit, score, pitch: pitch.reason, tag: tag.reason };
  }
  // The key groups are disjoint. Reward breadth across compatible keys once,
  // keeping the explanation about the closest group truthful.
  if (best?.pitch) best.score += support(compatible) - support(best.count);
  return best;
}

function musicalFit(index: Map<string, Point[]>, song: Song, mode?: KeyMode) {
  const bpm = taggedBpm(song);
  const keys = harmonies(displayKey(song.key ?? ""), mode);
  let best;
  for (const tag of tags(song)) {
    const fit = tagFit(index, bpm, keys, tag);
    if (fit && (!best || fit.score > best.score)) best = fit;
  }
  return best;
}

function explain(fit: NonNullable<ReturnType<typeof musicalFit>>, song: Song) {
  const { seed, count, pitch, tag, factor } = fit;
  const pace =
    factor === 2 ? " double-time" : factor === 0.5 ? " half-time" : "";
  return [
    localCredit(seed) &&
      seed.title &&
      "With " + seed.title + (count > 1 ? " +" + (count - 1) : ""),
    tag,
    pitch,
    factor && tempo(song.marks.bpm) + " BPM" + pace,
  ]
    .filter(Boolean)
    .join(" · ");
}

type Recommendation = { score: number; reason: string; badge?: Badge };

function label(song: Song) {
  return (localCredit(song) && song.title) || "a playlist track";
}

function prior(
  pair: Pairs,
  marked?: Map<Song, boolean>,
): Recommendation | undefined {
  if (marked) {
    const [seed, favorite] = Array.from(marked).sort(
      ([a, x], [b, y]) => Number(y) - Number(x) || a.id.localeCompare(b.id),
    )[0];
    const more =
      marked.size > 1 ? " · " + marked.size + " playlist tracks" : "";
    // Give each distinct marked partner a full vote, even for untagged tracks.
    return {
      score: 96 * marked.size + (favorite ? 200 : 0),
      reason:
        (favorite ? "Favorite mix with " : "Marked mix with ") +
        label(seed) +
        more,
      badge: favorite ? "favorite" : "marked",
    };
  }
  if (pair.live)
    return {
      score: 55,
      reason: "Played live with " + label(pair.live),
      badge: "livePair",
    };
  if (pair.recorded)
    return {
      score: 36,
      reason: "Recorded double with " + label(pair.recorded),
    };
  if (pair.practiced)
    return {
      score: 18,
      reason: "Practiced with " + label(pair.practiced),
      badge: "practicedPair",
    };
}

function suggestion(
  song: Song,
  fit: ReturnType<typeof musicalFit>,
  known?: Recommendation,
  credit?: Recommendation,
): Recommendation | undefined {
  const energy = fit ? energyFit(fit.seed.energy, song.energy) : 0;
  const score = (fit?.score ?? 0) + energy + (credit?.score ?? 0);
  if (known) return { ...known, score: known.score + score };
  if (!fit) return credit;
  const suffix = energy
    ? energy === 5
      ? " · Same energy"
      : " · Similar energy"
    : "";
  const prefix = credit ? credit.reason + " · " : "";
  return { score, reason: prefix + explain(fit, song) + suffix };
}

export function recommendPlaylist(
  rows: readonly Song[],
  playlist: readonly Song[],
  options: PlaylistOptions = {},
) {
  const reasons = new Map<string, string>();
  const badges = new Map<string, Badge>();
  const files = identities(playlist.length ? rows : [], playlist, options);
  const seeds = distinct(playlist, files, false);
  const result = {
    reasons,
    badges,
    dropMatches: undefined,
    seedCount: seeds.size,
  };
  if (!seeds.size) return { ...result, rows: [] as Song[] };
  const candidates = distinct(rows, files, true);
  const artists = artistNetwork(candidates.values(), seeds.values());
  const index = indexSeeds(seeds);
  const history = connections(seeds, files.identity, options);
  const marked = markedPartners(seeds, files.identity, options.groups);
  const related = indirectPairs(new Set(seeds.keys()), {
    groups: options.groups,
    recorded: options.history?.pairs,
    history: options.history,
    resolve: files.identity,
    hidden: (id) => files.hidden.has(id),
    playlist: true,
  });
  const ranked = [];
  for (const [id, song] of candidates) {
    if (seeds.has(id)) continue;
    const pair = history(id);
    if (!pair) continue;
    const known = prior(pair, marked.get(id)) ?? related.get(id);
    const fit = musicalFit(index, song, options.keyMode);
    const credit = artists(song);
    // An artist connection alone cannot override incompatible tagged tempos.
    if (!fit && !known && credit && !nearby(index.get("/")!, taggedBpm(song)))
      continue;
    const pick = suggestion(song, fit, known, credit);
    if (!pick) continue;
    reasons.set(song.id, pick.reason);
    if (pick.badge) badges.set(song.id, pick.badge);
    ranked.push({ song, score: pick.score });
  }
  ranked.sort(
    (a, b) => b.score - a.score || a.song.id.localeCompare(b.song.id),
  );
  return { ...result, rows: ranked.map((row) => row.song) };
}
