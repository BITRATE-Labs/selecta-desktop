import type { Song } from "./api";
import { contributorLinks, contributorPaths } from "./pair-network.ts";
import { lineageOf, type TrackLineage } from "./track-lineage.ts";

type Role = "original" | "remix" | "edit" | "bootleg" | "guest";
type Credit = { name: string; role: Role };
type Match = { score: number; reason: string };
type Reference = Pick<Song, "artist" | "title"> & Partial<Song>;

export function localCredit(song: Partial<Song>) {
  return !(
    song.privateTrack ||
    song.privateList ||
    song.inheritedLock ||
    song.remote ||
    song.friendPlay ||
    song.away != null
  );
}

function versionRole(kind: string) {
  if (kind === "bootleg" || kind === "edit") return kind;
  return kind.includes("remix") ? "remix" : "guest";
}

// The parser replaces this object when any title, artist, mix, remixer or path changes.
const cache = new WeakMap<TrackLineage, Credit[]>();
function creditsOf(song: Reference) {
  const lineage = lineageOf(song);
  const cached = cache.get(lineage);
  if (cached) return cached;
  const credits = new Map<string, Role>();
  function add(text: string, role: Role) {
    const name = text
      .trim()
      .normalize("NFC")
      .toLowerCase()
      .replace(/\s+/g, " ");
    if (!credits.has(name)) credits.set(name, role);
  }
  const { originals, guests, versions } = lineage;
  for (const name of originals) add(name, "original");
  for (const version of versions)
    for (const name of version.artists) add(name, versionRole(version.kind));
  for (const name of guests) add(name, "guest");
  const result = Array.from(credits, ([name, role]) => ({ name, role }));
  cache.set(lineage, result);
  return result;
}

function overlap(roles: Set<Role>, role: Role) {
  if (!roles.has(role) || role === "guest")
    return { score: 6, reason: "Shared contributor" };
  if (role === "original") return { score: 12, reason: "Same artist" };
  const reason =
    role === "remix"
      ? "Same remixer"
      : role === "bootleg"
        ? "Same bootleg artist"
        : "Same editor";
  return { score: 9, reason };
}

// Deck changes often reuse the collection. Check visible credit groups by
// identity so changing just one role or hiding a track invalidates its links.
const networks = new WeakMap<
  readonly Song[],
  {
    groups: Credit[][];
    links: ReturnType<typeof contributorLinks>;
  }
>();
function index(rows: Iterable<Song>, visible: (song: Song) => boolean) {
  const bySong = new Map<Song, Credit[]>();
  const groups: Credit[][] = [];
  for (const song of rows) {
    if (song.unavailable || !visible(song)) continue;
    const credits = creditsOf(song);
    bySong.set(song, credits);
    if (credits.length > 1) groups.push(credits);
  }
  const prior = Array.isArray(rows) && networks.get(rows);
  if (
    prior &&
    groups.length === prior.groups.length &&
    groups.every((group, i) => group === prior.groups[i])
  )
    return { bySong, links: prior.links };
  const links = contributorLinks(
    groups.map((group) => group.map((credit) => credit.name)),
  );
  if (Array.isArray(rows)) networks.set(rows, { groups, links });
  return { bySong, links };
}

export function artistNetwork(
  rows: Iterable<Song>,
  references: Iterable<Reference>,
  hidden?: (id: string) => boolean,
) {
  function visible(song: Reference) {
    if (!localCredit(song)) return false;
    if (!hidden || !song.id) return true;
    const canonical = song.recordingId ?? song.fileId;
    return (
      !hidden(song.id) &&
      (!canonical || canonical === song.id || !hidden(canonical))
    );
  }
  const anchors = new Map<string, Set<Role>>();
  for (const seed of references) {
    if (!visible(seed)) continue;
    for (const { name, role } of creditsOf(seed)) {
      const roles = anchors.get(name) ?? new Set<Role>();
      roles.add(role);
      anchors.set(name, roles);
    }
  }
  if (!anchors.size) return () => undefined;

  const { bySong, links } = index(rows, visible);
  const paths = contributorPaths(new Set(anchors.keys()), links);
  return (song: Song): Match | undefined => {
    let best: Match | undefined;
    for (const { name, role } of bySong.get(song) ?? []) {
      const roles = anchors.get(name);
      const match = roles ? overlap(roles, role) : paths.get(name);
      if (match && (!best || match.score > best.score)) best = match;
    }
    return best;
  };
}
