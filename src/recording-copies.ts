import type { Song } from "./api";
import { matchesAudio } from "./audio-filter.ts";
import { audioFormat, shownTitle } from "./track-columns.ts";

const clean = (s: string) =>
  s.normalize("NFC").toLowerCase().trim().replace(/\s+/g, " ");

// The same credit can be in the filename, in artist, or in both. Keep
// every version word, including a mix stored separately from the title.
function credit(song: Song) {
  let artist = clean(song.artist);
  let title = clean(shownTitle(song));
  const split = /^(.+?)\s+[-–—]\s+(.+)$/.exec(title);
  if (split && (!artist || split[1] === artist)) {
    artist = split[1];
    title = split[2];
  }
  if (!title || !artist) return;
  const duration = Number(song.meta?.TotalTime);
  if (!Number.isFinite(duration) || duration <= 0) return;
  return JSON.stringify([artist, title, duration]);
}

function eligible(song: Song) {
  if (song.privateTrack || song.privateList || song.remote || song.away != null)
    return false;
  return (
    (song.beatport?.state === "missing" && !!song.unavailable) ||
    matchesAudio(song, true, "any")
  );
}

export function recordingPath(song: Song) {
  // Identical file references often carry different titles and no store ID.
  // Match the drive and separators but preserve case in the rest of the path.
  if (
    eligible(song) &&
    !song.unavailable &&
    /^(?:[a-z]:[\\/]|\/)/i.test(song.path)
  ) {
    return song.path
      .replace(/^[a-z]:/i, (d) => d.toUpperCase())
      .replaceAll("\\", "/");
  }
}

export function recording(song: Song) {
  if (!eligible(song) || song.unavailable) return;
  const duration = Number(song.meta?.TotalTime);
  const isrc = song.meta?.ISRC?.replace(/[- ]/g, "").toUpperCase() ?? "";
  const store = song.beatport?.id ?? song.meta?.BeatportID ?? "";
  if (
    !/^[A-Z]{2}[A-Z0-9]{3}[0-9]{7}$/.test(isrc) &&
    !/^[1-9]\d{0,9}$/.test(store)
  )
    return;
  if (
    !Number.isFinite(duration) ||
    duration <= 0 ||
    !song.artist.trim() ||
    !song.title.trim()
  )
    return;
  return JSON.stringify([
    isrc,
    store,
    clean(song.artist),
    clean(shownTitle(song)),
    duration,
  ]);
}

function quality(s: Song) {
  if (s.unavailable) return -1;
  const { lossless, kbps } = audioFormat(s);
  return lossless ? Infinity : kbps;
}

// A catalogue reference or filename credit may describe the same row
// differently. Two ordinary files with matching rounded tags still need
// recording evidence (ISRC, exact path or a completed audio comparison).
function alternateLabel(s: Song) {
  return !!(s.beatport || s.nativeRow || /^.+?\s+[-–—]\s+.+$/.test(s.title));
}

type Join = (left: number, right: number) => void;

function addCredit(
  credits: Map<string, number | number[]>,
  key: string,
  i: number,
) {
  const rows = credits.get(key);
  if (rows == null) credits.set(key, i);
  else if (typeof rows === "number") credits.set(key, [rows, i]);
  else rows.push(i);
}

// Keep single credits as an index. Only common credits need a bucket.
function indexCandidates(songs: Song[], join: Join) {
  const ids = new Map<string, number>();
  const paths = new Map<string, number>();
  const credits = new Map<string, number | number[]>();
  for (const [i, s] of songs.entries()) {
    if (!eligible(s) || s.beatport?.state === "separate") continue;
    ids.set(s.id, i);
    const path = recordingPath(s);
    if (path) {
      const first = paths.get(path);
      if (first == null) paths.set(path, i);
      else join(i, first);
    }
    const key = credit(s);
    if (key) addCredit(credits, key, i);
  }
  return { ids, credits };
}

function matchCredit(songs: Song[], rows: number[], join: Join) {
  const codes = new Map<string, number>();
  for (const i of rows) {
    const code = songs[i].meta?.ISRC?.replace(/[- ]/g, "").toUpperCase() ?? "";
    if (!/^[A-Z]{2}[A-Z0-9]{3}[0-9]{7}$/.test(code)) continue;
    const same = codes.get(code);
    if (same == null) codes.set(code, i);
    else join(i, same);
  }
  // An untagged file must never bridge conflicting recording codes.
  if (codes.size < 2 && rows.some((i) => alternateLabel(songs[i])))
    for (const i of rows) join(i, rows[0]);
}

function collectCopies(songs: Song[], root: (index: number) => number) {
  // Only allocate a comparison list for actual groups, most tracks are unique.
  const grouped = new Map<number, Song[]>();
  for (const [i, s] of songs.entries()) {
    const group = root(i);
    if (group === i) continue;
    const members = grouped.get(group) ?? [songs[group]];
    members.push(s);
    grouped.set(group, members);
  }
  const copies = new Map<string, number>();
  const groups = new Map<string, Song[]>();
  for (const members of grouped.values()) {
    members.sort((a, b) => quality(b) - quality(a));
    copies.set(members[0].id, members.length);
    for (const member of members) groups.set(member.id, members);
  }
  return {
    rows: grouped.size
      ? songs.flatMap((s, i) =>
          root(i) === i ? (grouped.get(i)?.[0] ?? s) : [],
        )
      : songs,
    others: grouped.size
      ? songs.filter((s, i) => {
          const members = grouped.get(root(i));
          return members && members[0] !== s;
        })
      : [],
    copies,
    groups,
  };
}

// Group only the discovery rows. Every ID, playlist occurrence, cue and
// actual load still addresses exactly the file the DJ chose.
export function recordingCopies(
  songs: Song[],
  matches: readonly [string, string][] = [],
) {
  return indexRecordings(songs, matches)(songs);
}

// Keep positions, not the old rows. Each play refreshes per-file and combined
// counts without comparing the paths and credits of every song again.
export function indexRecordings(
  songs: Song[],
  matches: readonly [string, string][] = [],
) {
  const parent = songs.map((_, i) => i);
  function root(i: number) {
    while (i !== parent[i]) {
      parent[i] = parent[parent[i]];
      i = parent[i];
    }
    return i;
  }
  function join(i: number, j: number) {
    const a = root(i),
      b = root(j);
    parent[Math.max(a, b)] = Math.min(a, b);
  }
  const { ids, credits } = indexCandidates(songs, join);
  // The desktop has already compared the audio. Never follow a link
  // through a private, disconnected or absent track.
  for (const [a, b] of matches) {
    const i = ids.get(a),
      j = ids.get(b);
    if (i != null && j != null) join(i, j);
  }
  for (const rows of credits.values()) {
    if (typeof rows !== "number") matchCredit(songs, rows, join);
  }
  return (rows: Song[]) => collectCopies(rows, root);
}

function playCount(
  unique: ReadonlyMap<string, Song>,
  links: number,
  replaced?: Record<string, string>,
) {
  let count = 0;
  for (const song of unique.values()) {
    // The desktop already rolls older versions of a retagged file
    // into its current ID. Never count that local history twice.
    let next = replaced?.[song.id];
    for (let n = 0; next && !unique.has(next) && n < links; n++)
      next = replaced?.[next];
    if (!next || !unique.has(next)) count += song.localPlays ?? 0;
    count += song.sourcePlays ?? 0;
  }
  return count;
}

/** A grouped recording has one play total even when a playlist points to
 * its other file. Keep original members for per-file inspection and splits. */
export function recordingStats(
  copies: ReturnType<typeof recordingCopies>,
  replaced?: Record<string, string>,
) {
  const totals = new Map<string, number>();
  const links = replaced ? Object.keys(replaced).length : 0;
  for (const [id, members] of copies.groups) {
    if (totals.has(id)) continue;
    const unique = new Map(members.map((s) => [s.id, s]));
    const count = playCount(unique, links, replaced);
    for (const key of unique.keys()) totals.set(key, count);
  }
  const recordingId = (id: string) => copies.groups.get(id)?.[0].id ?? id;
  function show(song: Song) {
    const recordingPlays = totals.get(song.id);
    return recordingPlays === undefined
      ? song
      : { ...song, recordingPlays, recordingId: recordingId(song.id) };
  }
  const all = copies.copies.size
    ? copies.rows.map((song) => {
        const copyCount = copies.copies.get(song.id);
        return copyCount ? { ...show(song), copyCount } : song;
      })
    : copies.rows;
  return {
    all,
    recordingId,
    rows: (songs: Song[]) => (totals.size ? songs.map(show) : songs),
  };
}
