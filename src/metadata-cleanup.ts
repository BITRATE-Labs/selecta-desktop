import type { Song } from "./api";

type Proposal = {
  title?: string;
  artist?: string;
  reasons: string[];
  displaySafe?: true;
};

// Compare complete credits literally. Punctuation, collaborator order and
// accents can distinguish artists. Keep the spelling of the original fields.
const folded = (s: string) => s.normalize().toLowerCase();
const separator = /\p{Zs}+[-\u2013\u2014]\p{Zs}+/u;
// Require a list marker. A leading number alone can belong to the artist.
const trackNumber = /^(\d{1,3})(?:[.)]\p{Zs}+|\p{Zs}+[-\u2013\u2014]\p{Zs}+)/u;
function splitNumber(text: string) {
  const match = trackNumber.exec(text);
  return match && Number(match[1])
    ? { number: Number(match[1]), value: text.slice(match[0].length) }
    : { number: 0, value: text };
}
const unsafe = /[\p{Cc}\p{Bidi_Control}\u200b]/u;
const placeholder =
  /^(?:unknown(?: artist)?|untitled|various artists|(?:track|disc|cd) *\d+|n\/a)$/i;
const missingCredit = /^(?:unknown(?: artist)?|n\/a)?$/i;

function usableTitle(value: string) {
  if (!/[\p{L}\p{N}]/u.test(value) || placeholder.test(value)) return false;
  // A mix descriptor on its own can belong to the preceding title.
  if (separator.test(value)) return true;
  const text = value.replace(/ *[([][^()[\]]*[)\]]$/, "").trim();
  if (!text || /^(?:feat|ft|featuring)\.? +/i.test(text)) return false;
  if (/^(?:part|ep|episode|vol|volume)\.? *#?\d+$/i.test(text)) return false;
  return !/(?:^| )(?:mix|remix|vip|edit|version|bootleg|dub|instrumental|acapella|remaster(?:ed)?|live)(?: \d{4})?$/i.test(
    text,
  );
}

const audioExtension = /\.(?:mp3|aac|m4a|flac|aiff?|aifc|wav|ogg|opus|alac)$/i;
function isStoreNumber(song: Song, title: string, stem: string) {
  return (
    !!song.beatport &&
    /^\d+$/.test(song.beatport.id) &&
    title.replace(audioExtension, "") === song.beatport.id &&
    stem.replace(audioExtension, "") === song.beatport.id
  );
}
function usableCredit(credit: string) {
  return (
    /\p{L}/u.test(credit) &&
    !credit.startsWith("[") &&
    !placeholder.test(credit) &&
    !/^(?:\d+[.)\]_\p{Zs}-]|[A-Z]{2,}\d{3,}$)/iu.test(credit)
  );
}
function removeArtistPrefix(artist: string, title: string) {
  const { number, value } = splitNumber(artist);
  if (number && !usableCredit(value)) return;
  const expected = folded(value);
  const numericArtist = /^\d+$/.test(artist);
  let index = number;
  let remaining = title;
  while (remaining) {
    // A numeric artist followed by a dash is itself the full credit.
    const part = numericArtist
      ? { number: 0, value: remaining }
      : splitNumber(remaining);
    const boundary = separator.exec(part.value);
    if (!boundary || folded(part.value.slice(0, boundary.index)) !== expected)
      break;
    if (index && part.number && index !== part.number) return;
    index ||= part.number;
    remaining = part.value.slice(boundary.index + boundary[0].length);
  }
  if (remaining !== title && usableTitle(remaining))
    return { artist: value, title: remaining, numbered: !!index };
}
/** Gaps where a credit can be proposed without contradicting a real tag. */
export function creditGaps(song: Song) {
  const title = song.title?.trim() ?? "",
    artist = song.artist?.trim() ?? "";
  const file = song.path?.split(/[\\/]/).pop() ?? "";
  const stem = file.replace(audioExtension, "");
  const numbered = isStoreNumber(song, title, stem);
  const missingArtist = missingCredit.test(artist);
  const filenameTitle =
    missingArtist &&
    audioExtension.test(file) &&
    [file, stem].some((t) => folded(t) === folded(title)) &&
    /(?:[-\u2013\u2014_~]|\s\/\s)/u.test(stem);
  return {
    artist: missingArtist,
    title: !title || placeholder.test(title) || numbered || filenameTitle,
    filenameTitle,
  };
}
export function fromFilename(path: string, artist: string, title: string) {
  return filenamePair(path, artist, title, false);
}

function filenamePair(
  path: string,
  artist: string,
  title: string,
  review: boolean,
) {
  if (/^[a-z][\w+.-]*:\/\//i.test(path)) return;
  const file = path.split(/[\\/]/).pop() ?? "";
  if (file.length > 1024 || unsafe.test(file)) return;
  const stem = file.replace(audioExtension, "");
  if (stem === file) return;
  const source = splitNumber(stem);
  const tag = splitNumber(artist);
  const parts = source.value.split(separator);
  // Numbered files and repeated credits need a matching tag and explicit
  // review. Vault display names use the simpler, single-separator rule.
  if (
    (!review || !(artist || title)) &&
    (source.number || tag.number || parts.length !== 2)
  )
    return;
  const credit = parts[0].trim();
  if (!usableCredit(credit)) return;
  if (artist && folded(tag.value) !== folded(credit)) return;
  const name = removeArtistPrefix(artist || credit, stem.trim())?.title;
  if (!name || separator.test(name) || /^\d+$/.test(name)) return;
  if (title && ![name, stem, file].some((t) => folded(t) === folded(title)))
    return;
  return {
    artist: tag.value || credit,
    title: folded(title) === folded(name) ? title : name,
  };
}

// An index entry represents the complete ordered credit. Do not learn names
// by splitting a collaborator list or taking words out of a remixed title.
type Credit = { spelling: string; onlyId?: string };
export type KnownArtists = Map<string, Credit | null>;
function artistKey(value: string) {
  return folded(value)
    .replace(/\p{Zs}+/gu, " ")
    .replace(/ (?:ft|feat|featuring)\.? /g, " feat ")
    .replace(/ *(?:,|;) *| (?:&|\+|x|and) /g, " & ");
}

function publicLocal(song: Song) {
  return (
    !!song.id &&
    !(
      song.remote ||
      song.unavailable ||
      song.away ||
      song.friendPlay ||
      song.supplier ||
      song.roomContribution ||
      song.privateTrack ||
      song.privateList ||
      song.inheritedLock ||
      song.lockReason ||
      /^[a-z][\w+.-]*:\/\//i.test(song.path ?? "") ||
      /^(?:ref|bp|waiting):/.test(song.id)
    )
  );
}

/** Add a scan batch. Conflicting spellings disable an alias regardless of order. */
export function buildKnownArtists(
  songs: readonly Song[],
  index: KnownArtists = new Map(),
) {
  for (const song of songs) {
    if (!publicLocal(song)) continue;
    const artist = song.artist?.trim();
    if (
      !artist ||
      artist.length > 256 ||
      unsafe.test(song.artist) ||
      !usableCredit(artist) ||
      audioExtension.test(artist) ||
      /:\/\//.test(artist)
    )
      continue;
    const key = artistKey(artist);
    const spelling = folded(artist);
    const prior = index.get(key);
    if (prior === undefined) index.set(key, { spelling, onlyId: song.id });
    else if (prior && prior.spelling !== spelling) index.set(key, null);
    else if (prior?.onlyId && prior.onlyId !== song.id)
      index.set(key, { spelling });
  }
  return index;
}

const divider =
  /\p{Zs}+[-\u2013\u2014~]\p{Zs}*|[-\u2013\u2014~]\p{Zs}+|\p{Zs}+[_|/]\p{Zs}+|_-_/u;
const catalog =
  /^(?:\[([A-Z]{2,10}-?\d{2,8}|[1-9]\d{4,9})\](?:\p{Zs}*[-_])?|([A-Z]{2,10}-?\d{3,8}|[1-9]\d{4,9})(?:\p{Zs}+-\p{Zs}+|[_-]))/u;

function stripPrefix(text: string) {
  const code = catalog.exec(text);
  if (code)
    return {
      marker: code[1] ?? code[2],
      value: text.slice(code[0].length).trimStart(),
    };
  const track = /^(?:\[(\d{1,3})\]|(\d{1,3})_)\p{Zs}*/u.exec(text);
  if (track)
    return {
      marker: String(Number(track[1] ?? track[2])),
      value: text.slice(track[0].length),
    };
  const { number, value } = splitNumber(text);
  return { marker: number ? String(number) : "", value };
}

function plausibleTitle(value: string, tagged: boolean) {
  if (
    !usableTitle(value) ||
    /^[-~_]|[-~_]$/.test(value) ||
    /^(?:remix|rmx|mix|edit) by |[([]\s*(?:feat(?:uring)?|ft)?\.?\s*[)\]]/i.test(
      value,
    )
  )
    return false;
  const unwrapped = value.replace(/\([^()]*\)|\[[^[\]]*\]/g, "").trim();
  if (
    !usableTitle(unwrapped) ||
    /[()[\]]/.test(unwrapped) ||
    /(?:^| )(?:rmx|rework|flip|remix|feat|ft|featuring)\.?(?:,|$)/i.test(
      unwrapped,
    )
  )
    return false;
  const parts = unwrapped.split(divider);
  // A second boundary can name another track. Keep a clear version suffix
  // only when the artist tag already fixes the first boundary.
  return (
    parts.length === 1 ||
    (tagged &&
      parts.length === 2 &&
      usableTitle(parts[0]) &&
      /^(?:(?:original|extended|radio|club|dub|instrumental) )?(?:mix|edit|version|vip)$/i.test(
        parts[1],
      ))
  );
}

function splitCredit(text: string, id: string, known?: KnownArtists) {
  const marked = divider.exec(text);
  // A bare dash or underscore may be part of a name. A second such
  // boundary leaves more than one place to split, even with a known name.
  const cut = marked ?? (known && /^([^_~-]+)([_~-])([^_~-]+)$/.exec(text));
  if (!cut) return;
  const artist = marked ? text.slice(0, marked.index).trim() : cut[1];
  const title = marked
    ? text.slice(marked.index + marked[0].length).trim()
    : cut[3];
  if (!artist || !title) return;
  const evidence = known?.get(artistKey(artist));
  const spelling = evidence?.onlyId === id ? undefined : evidence?.spelling;
  if (!marked && !spelling) return;
  return { artist, title, spelling, marked: !!marked };
}

function reviewPair(
  raw: string,
  artist: string,
  id: string,
  known?: KnownArtists,
) {
  const tag = stripPrefix(artist);
  const numeric = /^\d+$/.test(artist);
  let marker = tag.marker;
  let name = raw;
  let credit = tag.value;
  let supported = false;
  let marked = true;
  let repeats = 0;
  while (name) {
    const part = numeric ? { value: name, marker: "" } : stripPrefix(name);
    const pair = splitCredit(part.value, id, known);
    if (!pair) break;
    if (
      credit &&
      folded(credit) !== folded(pair.artist) &&
      !(pair.spelling && artistKey(credit) === artistKey(pair.artist))
    )
      break;
    if (marker && part.marker && marker !== part.marker) return;
    marker ||= part.marker;
    credit ||= pair.artist;
    supported ||= !!pair.spelling;
    marked &&=
      pair.marked &&
      folded(credit) === folded(pair.artist) &&
      (!pair.spelling || pair.spelling === folded(pair.artist));
    repeats++;
    name = pair.title;
  }
  if (!repeats || !credit || ((!artist || tag.marker) && !usableCredit(credit)))
    return;
  if (!artist && /(?:^| )(?:remix|rmx|bootleg|edit|vip)$/i.test(credit)) return;
  if (!plausibleTitle(name, !!artist) || (!artist && /^\d+$/.test(name)))
    return;
  return { artist: credit, title: name, marker, supported, repeats, marked };
}

function repeatedTag(
  artist: string,
  title: string,
  stem: string,
  id: string,
  index?: KnownArtists,
) {
  if (!artist || !title || !stem || !divider.test(artist)) return;
  const existing = index?.get(artistKey(artist));
  if (existing === null || (existing && existing.onlyId !== id)) return;
  const source = reviewPair(stem, "", id, index);
  if (!source || source.marker || folded(title) !== folded(source.title))
    return;
  const parts = artist.split(divider);
  const duplicate =
    parts.length === 2 &&
    parts.every((p) => folded(p) === folded(source.artist));
  if (!duplicate && !(source.supported && folded(artist) === folded(stem)))
    return;
  return {
    artist: source.artist,
    title,
    safe: false,
    reason: "Repeated filename credit",
  };
}

function storeConflict(song: Song, marker: string) {
  return (
    /^\d{5,10}$/.test(marker) &&
    [song.beatport?.id, song.meta?.BeatportTag, song.meta?.BeatportID].some(
      (id) => id && id !== marker,
    )
  );
}

function localCredits(
  song: Song,
  artist: string,
  title: string,
  known?: KnownArtists,
) {
  const path = song.path ?? "";
  if (/^[a-z][\w+.-]*:\/\//i.test(path)) return;
  const file = path.split(/[\\/]/).pop() ?? "";
  const stem =
    file.length <= 1024 && !unsafe.test(file) && audioExtension.test(file)
      ? file.replace(audioExtension, "").trim()
      : "";
  if (stem && storeConflict(song, stripPrefix(stem).marker)) return;
  const tag = missingCredit.test(artist) ? "" : artist;
  if (placeholder.test(tag)) return;
  const name = placeholder.test(title) ? "" : title;
  const fileTitle =
    !!stem && [file, stem].some((s) => folded(s) === folded(name));
  const standalone = !path && audioExtension.test(name) && !/[\\/]/.test(name);
  const raw = fileTitle
    ? stem
    : standalone
      ? name.replace(audioExtension, "")
      : name;
  const index = known && publicLocal(song) ? known : undefined;
  const repeated = repeatedTag(tag, name, stem, song.id, index);
  if (repeated) return repeated;
  let pair = raw ? reviewPair(raw, tag, song.id, index) : undefined;
  let titleAgrees = false;
  if (!pair || (!tag && !fileTitle && !standalone && !pair.supported)) {
    if (!stem || fileTitle || (name && tag && !stripPrefix(tag).marker)) return;
    pair = reviewPair(stem, tag, song.id, index);
    if (!pair || (name && folded(name) !== folded(pair.title))) return;
    titleAgrees = !!name;
  } else if (stem && !fileTitle) {
    const other = reviewPair(stem, "", song.id, index);
    if (
      other &&
      (folded(other.title) !== folded(pair.title) ||
        artistKey(other.artist) !== artistKey(pair.artist) ||
        (other.marker && pair.marker && other.marker !== pair.marker))
    )
      return;
  }
  if (!tag && !name && !pair.supported && (pair.marker || pair.repeats > 1))
    return;
  if (
    (!tag || !pair.marked) &&
    index &&
    (index.has(artistKey(raw)) || index.has(artistKey(pair.title)))
  )
    return;
  if (storeConflict(song, pair.marker)) return;
  let reason = "Artist and title from filename";
  if (pair.marker)
    reason = /^\d{1,3}$/.test(pair.marker)
      ? "Track number and repeated artist"
      : "Catalog number and artist";
  else if (tag && name && !titleAgrees) reason = "Artist repeated in title";
  else if (!fileTitle && !titleAgrees && name && !standalone)
    reason = "Known artist in title";
  return {
    artist: pair.artist,
    title: titleAgrees ? name : pair.title,
    safe: pair.marked && (!!tag || titleAgrees || pair.supported),
    reason,
  };
}

/** A local suggestion only. Never change the file, source tags or track ID. */
export function cleanupMetadata(song: Song, known?: KnownArtists): Proposal {
  const result: Proposal = { reasons: [] };
  const originalArtist = song.artist ?? "";
  const originalTitle = song.title ?? "";
  if (
    song.remote ||
    originalArtist.length > 1024 ||
    originalTitle.length > 1024 ||
    unsafe.test(originalArtist) ||
    unsafe.test(originalTitle)
  )
    return result;
  let artist = originalArtist.trim();
  let title = originalTitle.trim();
  const pair = localCredits(song, artist, title, known);
  if (pair) {
    ({ artist, title } = pair);
    if (pair.safe) result.displaySafe = true;
    result.reasons.push(pair.reason);
  }
  if (artist && artist !== originalArtist) result.artist = artist;
  if (title && title !== originalTitle) result.title = title;
  if (!result.reasons.length && (result.artist || result.title))
    result.reasons.push("Extra spaces");
  return result;
}
