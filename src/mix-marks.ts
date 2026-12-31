import { describeRoutes } from "./mix-connections.ts";
import { artistNetwork } from "./artist-network.ts";
import { energyFit, indirectPairs } from "./pair-network.ts";
import { dropPairs, timingKey, knownDrops } from "./drop-timing.ts";
import { landmarks } from "./smart-snap.ts";
import { dateRange, localDay, matchesDate } from "./audio-filter.ts";
import type { Song, Deck } from "./api";
import { genres, isTagOption, tagOption, styleKey } from "./track-tags.ts";
export { genres };
import {
  alternate,
  matchDrops,
  type DropMatch,
  novelty,
  pairingHistory,
  type Discovery,
  type Badge,
} from "./discovery.ts";
import type { MixSnapshot } from "./mix-snapshot.ts";
type SavedPoint = {
  at: number;
  offMaster?: true;
  mix?: MixSnapshot;
  favorite?: true;
};
/** One mark. Every point has the time of the press, in milliseconds. */
export type Group = (SavedPoint & { id: string; when?: number })[];
export type Tag = SavedPoint & {
  color: string;
  group: number;
  key: string;
  slot: number;
  order: number;
};
export function capture(
  decks: Deck[],
  songs: (Song | undefined)[],
  onMaster: (side: number) => boolean = () => true,
  snapshot?: (side: number) => MixSnapshot,
): Group {
  return decks
    .flatMap((d, i): Group => {
      if (!d.playing || !d.length || !d.id) return [];
      const point = landmarks(d, songs[i], true).findLast((p) => p.at <= d.pos);
      const saved = {
        id: d.id,
        at: point?.at ?? 0,
        ...(snapshot && { mix: snapshot(i) }),
      };
      return [onMaster(i) ? saved : { ...saved, offMaster: true }];
    })
    .sort(
      (a, b) =>
        a.id.localeCompare(b.id) ||
        a.at - b.at ||
        Number(!!a.offMaster) - Number(!!b.offMaster),
    );
}
// A second press inside a phrase only adds another mark when the mix
// changed. Time and momentary meter levels move even with hands off.
const passing = new Set(["pos", "peak", "when", "favorite"]);
export function markKey(group: Group) {
  return JSON.stringify(group, (key, value) =>
    passing.has(key) ? undefined : value,
  );
}

export function mixConfirmation(group: Group, duplicate = false) {
  const off = group.filter((p) => p.offMaster).length;
  const label = group.length === 1 ? "Phrase" : "Mix";
  const status = label + (duplicate ? " already marked" : " marked");
  if (group.length === 1)
    return status + (off ? " · Off master" : " · On master");
  return (
    status +
    " · " +
    (group.length - off) +
    " on master" +
    (off ? " · " + off + " off master" : "")
  );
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
    const key = markKey(group);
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
      list.push({
        at: p.at,
        offMaster: p.offMaster,
        mix: p.mix,
        favorite: p.favorite,
        color,
        group: index,
        key,
        slot,
        order,
      });
      result.set(p.id, list);
    }
  }
  return result;
}
export function keyWeight(a: string, b: string) {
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
export function matchesGenre(song: Song, genre: string) {
  if (isTagOption(genre))
    return !!song.tagGroups?.some((t) => tagOption(t.id) === genre);
  return (
    !genre ||
    genres(song.meta?.Genre).some(
      (t) => t.toLowerCase() === genre.toLowerCase(),
    )
  );
}
// Current, half- and double-time grids can describe the same pulse. Prefer
// the native reading on a tie. Drop intervals still use the actual grid.
function paceFit(bpm: number, song: Song) {
  const rate =
    bpm > 0 && song.tagged !== false && Number.isFinite(song.marks?.bpm)
      ? song.marks.bpm / bpm
      : 0;
  const factor = rate < 0.75 ? 0.5 : rate > 1.5 ? 2 : 1;
  const delta = Math.abs(rate / factor - 1);
  const value = delta <= 0.06 ? 32 - 200 * delta : 20 - 150 * (delta - 0.06);
  const weight = Math.max(0, value - (factor === 1 ? 0 : 5));
  const label =
    factor === 1 ? "" : factor === 2 ? " double-time" : " half-time";
  return { delta, weight, label, native: factor === 1 };
}

function pairingScore(
  marks: number | undefined,
  favorite: boolean,
  live: number,
  paired: boolean,
  practice: boolean,
) {
  // Key, tempo and style add up to about 110. No plain mark passes a favorite.
  if (marks) return marks * 80 + (favorite ? 200 : 0);
  if (live) return 46 + Math.min(12, (live - 1) * 4);
  if (paired) return 36;
  return practice ? 18 : 0;
}

// Keep ties steady while browsing, even if a library refresh reorders rows.
function dailyOrder(id: string, day: number) {
  let h = day;
  for (let i = 0; i < id.length; i++)
    h = Math.imul(h ^ id.charCodeAt(i), 16777619);
  return Math.imul(h ^ (h >>> 16), 0x45d9f3b) >>> 0;
}

type Recorded = readonly [string, string][];
type Chance = ReturnType<ReturnType<typeof novelty>>;
type Pace = ReturnType<typeof paceFit>;

function eligibleSongs(
  loaded: Set<string>,
  played?: ReadonlySet<string>,
  discovery?: Discovery,
) {
  const excluded = discovery?.exclude
    ? new Set([...loaded, ...discovery.exclude])
    : loaded;
  const pairings = discovery && pairingHistory(discovery.history, loaded);
  const filter = discovery?.filter ?? "all";
  const playedLive = discovery?.history.performed;
  const debut = (id: string) => !!playedLive?.size && !playedLive.has(id);
  function eligible(s: Song) {
    return (
      !s.unavailable &&
      !excluded.has(s.recordingId ?? s.id) &&
      !played?.has(s.id) &&
      (!pairings || pairings.allows(s.recordingId ?? s.id, filter))
    );
  }
  return { eligible, pairings, debut };
}

function partnersOf(
  rows: Song[],
  loaded: Set<string>,
  groups: Group[],
  recorded: Recorded,
  pairings: ReturnType<typeof pairingHistory> | undefined,
  discovery?: Discovery,
) {
  const matches = new Map<string, number>();
  const favorites = new Set<string>();
  // Keep every marked cue available for recall. Only suggest pairings
  // between tracks that were routed to master together.
  const audible = groups.map((group) => group.filter((p) => !p.offMaster));
  for (const g of audible) {
    const count = new Set(g.filter((p) => loaded.has(p.id)).map((p) => p.id))
      .size;
    if (count)
      for (const p of g) {
        matches.set(p.id, Math.max(matches.get(p.id) ?? 0, count));
        if (p.favorite) favorites.add(p.id);
      }
  }
  const partners = new Set<string>();
  for (const [a, b] of recorded) {
    if (loaded.has(a)) partners.add(b);
    if (loaded.has(b)) partners.add(a);
  }
  const related = indirectPairs(loaded, {
    groups: audible,
    recorded,
    history: discovery?.history,
    hidden: discovery?.hidden,
    explain: describeRoutes(rows),
  });
  return (id: string) => {
    const link = related.get(id);
    const marks = matches.get(id);
    const live = pairings?.live.get(id) ?? 0;
    const practiced = !live && !!pairings?.practice.has(id);
    const double = partners.has(id);
    const favorite = favorites.has(id);
    return {
      marked: !!marks,
      favorite,
      double,
      live,
      practiced,
      reason: link?.reason,
      score:
        pairingScore(marks, favorite, live, double, practiced) +
        (link?.score ?? 0),
    };
  };
}
type Partner = ReturnType<ReturnType<typeof partnersOf>>;

function dropTiming(
  delays: number[],
  previous: ReturnType<typeof knownDrops>,
  discovery?: Discovery,
) {
  const sources = discovery?.discover ? discovery.drops : undefined;
  const match = sources && discovery && matchDrops(sources, discovery.history);
  const hasDelays = (sources ?? delays).length > 0;
  function offsets(s: Song) {
    if (s.phrases != null) return dropPairs(s);
    if (!s.remote && !s.phraseReadOnly && !("roomGrid" in s))
      return previous.get(timingKey(s));
  }
  return (s: Song, pace: Pace) => {
    if (!hasDelays || !pace.native || pace.delta > 0.06) return false;
    const at = offsets(s);
    if (!at) return false;
    if (!match) return at.some((p) => delays.includes(p.beats));
    return match(s.recordingId ?? s.id, at) ?? false;
  };
}

function harmonicFit(
  key: string,
  candidate: string,
  mode: Discovery["keyMode"] = "normal",
) {
  const relation = keyWeight(key, candidate);
  const paired = (relation === 40 || relation === 34) && mode !== "normal";
  const weight = paired
    ? mode === "paired" || candidate.endsWith(mode)
      ? 40
      : 34
    : relation;
  return { relation, weight };
}

type MatchOptions = Discovery & { referenceSong?: Song };

function deckArtists(
  rows: Song[],
  loaded: Set<string>,
  artist: string,
  options?: MatchOptions,
) {
  const hidden = options?.hidden;
  if (hidden && [...loaded].some(hidden)) return () => undefined;
  const anchor =
    options?.referenceSong ??
    (artist ? rows.find((s) => loaded.has(s.recordingId ?? s.id)) : undefined);
  const reference = anchor?.artist
    ? anchor
    : { ...anchor, artist, title: anchor?.title ?? "" };
  return artistNetwork(rows, [reference], hidden);
}

function musicalFit(
  key: string,
  artists: ReturnType<typeof artistNetwork>,
  genre: string,
  wheel: (s: Song) => string,
  discovery?: Discovery,
) {
  const styles = new Set(
    [...genres(genre), ...(discovery?.styles ?? [])].map(styleKey),
  );
  return (s: Song, pace: Pace, delayed: boolean) => {
    const energy = energyFit(discovery?.energy, s.energy);
    const credit = artists(s);
    const style = styles.size
      ? (s.tags?.find((t) => styles.has(styleKey(t.name)))?.name ??
        genres(s.meta?.Genre).find((t) => styles.has(styleKey(t))) ??
        s.tagGroups?.find((t) => styles.has(styleKey(t.name)))?.name)
      : undefined;
    const { relation, weight } = harmonicFit(key, wheel(s), discovery?.keyMode);
    const fit =
      weight +
      (style ? 6 : 0) +
      pace.weight +
      (credit?.score ?? 0) +
      (delayed ? 12 : 0);
    return { relation, fit, energy, credit, style };
  };
}

function keyReason(relation: number) {
  if (relation === 40) return "Same key";
  if (relation === 34) return "Parallel key";
  if (relation === 30) return "Relative key";
  if (relation === 25) return "Adjacent key";
}

function describeMatch(
  s: Song,
  p: Partner,
  pace: Pace,
  fit: ReturnType<ReturnType<typeof musicalFit>>,
  debut: boolean,
  delayed: boolean,
) {
  const { relation, credit, style, energy } = fit;
  return [
    p.marked && (p.favorite ? "Favorite mix" : "Marked mix"),
    p.live > 0 && "Played together live",
    p.practiced && "Practiced together",
    !p.live && p.double && "Recorded double",
    debut && "No plays in saved performances",
    p.reason,
    delayed && "Matching drop delay",
    keyReason(relation),
    pace.weight > 0 && s.marks.bpm + " BPM" + pace.label,
    energy > 0 && (energy === 5 ? "Same energy" : "Similar energy"),
    credit?.reason,
    style,
  ]
    .filter(Boolean)
    .join(" · ");
}

function matchBadge(
  p: Partner,
  pair: DropMatch | undefined,
  hint: Chance | undefined,
  debut: boolean,
): Badge | undefined {
  if (p.favorite) return "favorite";
  if (p.marked) return hint?.badge;
  if (pair) return "delayed";
  if (p.live) return "livePair";
  if (p.practiced) return "practicedPair";
  return hint?.badge ?? (debut ? "debut" : undefined);
}

// Once a tempo exists, reserve discovery slots for tracks that can play at that speed.
function discoveryBonus(bpm: number, hasDeck: boolean, discovery?: Discovery) {
  const liveHistory = hasDeck && !!discovery?.history.livePairs?.size;
  return (
    hint: Chance | undefined,
    delta: number,
    fit: number,
    p: Partner,
    pair?: DropMatch,
  ) => {
    if (!discovery?.discover || !hint || !(bpm <= 0 || delta <= 0.06)) return 0;
    const practiced = pair ? pair.history === "practice" : p.practiced;
    const untried = pair ? pair.history === "new" : !p.live && liveHistory;
    return fit + hint.bonus + (practiced ? 28 : untried ? 8 : 0);
  };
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
  recorded: Recorded = [],
  discovery?: MatchOptions,
) {
  const badges = new Map<string, Badge>();
  const dropMatches = new Map<string, DropMatch>();
  const assess = discovery && novelty(discovery);
  const reasons = new Map<string, string>();
  const loaded = new Set(ids);
  const { eligible, pairings, debut } = eligibleSongs(
    loaded,
    played,
    discovery,
  );
  function openingTracks() {
    const now = discovery?.now ?? new Date();
    const day = Date.parse(localDay(now)) / 86400000;
    const week = dateRange("7", now),
      month = dateRange("30", now);
    const marked = new Set(groups.flatMap((group) => group.map((p) => p.id)));
    const favorites = new Set(
      groups.flatMap((group) =>
        group.flatMap((p) => (p.favorite ? [p.id] : [])),
      ),
    );
    const paired = new Set(recorded.flat());
    function openingScore(s: Song) {
      const id = s.recordingId ?? s.id;
      if (favorites.has(id)) return 5;
      if (marked.has(id)) return 4;
      if (paired.has(id)) return 3;
      if (matchesDate(s, "released", week)) return 2;
      if (matchesDate(s, "added", month)) return 1;
      return 0;
    }
    const seen = new Set<string>();
    const picks = [];
    for (const s of rows) {
      if (!eligible(s) || seen.has(s.id)) continue;
      seen.add(s.id);
      const score = openingScore(s);
      if (score)
        reasons.set(
          s.id,
          [
            "",
            "Added in the last 30 days",
            "Released in the last 7 days",
            "Recorded double",
            "Marked mix",
            "Favorite mix",
          ][score],
        );
      const badge =
        (score === 5 ? "favorite" : undefined) ??
        assess?.(s, false, score >= 3).badge ??
        (debut(s.recordingId ?? s.id) ? "debut" : undefined);
      if (badge) badges.set(s.id, badge);
      picks.push({ s, score, order: dailyOrder(s.id, day) });
    }
    picks.sort(
      (a, b) =>
        b.score - a.score || a.order - b.order || a.s.id.localeCompare(b.s.id),
    );
    return { rows: picks.map((p) => p.s), reasons, badges, dropMatches };
  }
  if (
    !loaded.size &&
    !discovery?.discover &&
    !discovery?.styles?.length &&
    ![key, bpm, artist, genre].some(Boolean)
  )
    return openingTracks();
  const partner = partnersOf(
    rows,
    loaded,
    groups,
    recorded,
    pairings,
    discovery,
  );
  const timing = dropTiming(delays, previous, discovery);
  const artists = deckArtists(rows, loaded, artist, discovery);
  const music = musicalFit(key, artists, genre, wheel, discovery);
  const bonus = discoveryBonus(bpm, loaded.size > 0, discovery);
  const ranked = rows
    .filter(eligible)
    .map((s) => {
      const pace = paceFit(bpm, s);
      const match = timing(s, pace);
      const pair = typeof match === "object" ? match : undefined;
      if (pair) dropMatches.set(s.id, pair);
      const delayed = !!match;
      const sound = music(s, pace, delayed);
      const id = s.recordingId ?? s.id;
      const p = partner(id);
      const first = debut(id);
      const why = describeMatch(s, p, pace, sound, first, delayed);
      if (why) reasons.set(s.id, why);
      const hint = assess?.(s, p.marked, p.marked || p.double);
      const badge = matchBadge(p, pair, hint, first);
      if (badge) badges.set(s.id, badge);
      const score = p.score + sound.fit + sound.energy;
      const fresh = bonus(hint, pace.delta, sound.fit, p, pair);
      return { s, score, fresh };
    })
    .filter((x) => x.score > 0 || x.fresh > 0)
    .sort((a, b) => b.score - a.score);
  return {
    rows: discovery?.discover ? alternate(ranked) : ranked.map((x) => x.s),
    reasons,
    badges,
    dropMatches,
  };
}
export function rank(...args: Parameters<typeof recommend>) {
  return recommend(...args).rows;
}
