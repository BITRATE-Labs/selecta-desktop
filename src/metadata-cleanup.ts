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
function audioFile(path: string) {
  if (/^[a-z][\w+.-]*:\/\//i.test(path)) return;
  const file = path.split(/[\\/]/).pop() ?? "";
  const stem =
    safeText(file) && audioExtension.test(file)
      ? file.replace(audioExtension, "")
      : "";
  return { file, stem };
}

function filenameCredit(stem: string, artist: string) {
  const source = splitNumber(stem);
  const tag = splitNumber(artist);
  const parts = source.value.split(separator);
  // Vault display names require a single unnumbered credit.
  if (source.number || tag.number || parts.length !== 2) return;
  const credit = parts[0].trim();
  if (!usableCredit(credit)) return;
  if (artist && folded(tag.value) !== folded(credit)) return;
  return { artist: tag.value || credit, credit };
}

export function fromFilename(path: string, artist: string, title: string) {
  const audio = audioFile(path);
  if (!audio?.stem) return;
  const { file, stem } = audio;
  const pair = filenameCredit(stem, artist);
  if (!pair) return;
  const name = removeArtistPrefix(artist || pair.credit, stem.trim())?.title;
  if (!name || separator.test(name) || /^\d+$/.test(name)) return;
  const key = folded(title);
  if (title && ![name, stem, file].some((t) => folded(t) === key)) return;
  return {
    artist: pair.artist,
    title: key === folded(name) ? title : name,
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

function indexedArtist(song: Song) {
  const artist = song.artist?.trim();
  if (
    !artist ||
    artist.length > 256 ||
    unsafe.test(song.artist) ||
    !usableCredit(artist) ||
    audioExtension.test(artist) ||
    /:\/\//.test(artist)
  )
    return;
  return artist;
}

/** Add a scan batch. Conflicting spellings disable an alias regardless of order. */
export function buildKnownArtists(
  songs: readonly Song[],
  index: KnownArtists = new Map(),
) {
  for (const song of songs) {
    if (!publicLocal(song)) continue;
    const artist = indexedArtist(song);
    if (!artist) continue;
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

// Keep all letters, accents, numbers and featured roles. Only the artist
// side can use an alternate separator between collaborators.
const printed = (text: string) =>
  folded(text)
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/\p{Zs}+/gu, " ");
const printedCredit = (text: string) =>
  printed(text.normalize("NFKC")).replace(/ *([,;&]) */g, "$1");
const joinedCredit = (text: string) =>
  printedCredit(text).replace(/[,;]/g, "&");

const titleWords = (text: string) =>
  folded(text)
    .match(/[\p{L}\p{N}]+(?:[.,:-]\d+)*/gu)
    ?.join(" ");

function filenameEvidence(
  raw: string,
  stem: string,
  tag: string,
  fileTitle: boolean,
) {
  if (!tag || !stem) return;
  if (fileTitle) return "title";
  const [by, ...title] = raw.split(separator);
  if (!title.length) return;
  const [fileBy, ...parts] = stem.split(separator);
  if (
    printedCredit(fileBy) !== printedCredit(tag) ||
    joinedCredit(by) !== joinedCredit(fileBy)
  )
    return;
  // A numbered album filename may carry the release name before the track.
  // The whole final title, including every version word and number, must agree.
  const numbered =
    title.length === 1 &&
    parts.length > 1 &&
    /^\d{1,3}[.)]?(?: |$)/.test(parts.at(-2) ?? "");
  if (!numbered && parts.length !== title.length) return;
  const candidate = numbered ? parts.slice(-1) : parts;
  if (title.every((value, i) => titleWords(value) === titleWords(candidate[i])))
    return "artist";
}

const unwrapped = (title: string) =>
  title.replace(/\([^()]*\)|\[[^[\]]*\]/g, "").trim();
const incompleteCredit =
  /(?:^| )(?:rmx|rework|flip|remix|feat|ft|featuring)\.?(?:,|$)/i;

function editionSuffix(first: string, base: string, part: string) {
  if (
    /^(?:v(?:ersion)?\s?\d+|(?:master|final)(?: \d+)?|free (?:download|dl))$/i.test(
      part,
    )
  )
    return true;
  if (
    /\bvol(?:ume)?\.? *\d+$/i.test(base) &&
    /^\d{1,3}[.)]? +\p{L}/u.test(part)
  )
    return true;
  if (/\b(?:remix|rmx|edit|bootleg|flip)\b/i.test(first)) return false;
  return (
    /^(?:.+ )?(?:remix|rmx|mix|edit|vip|bootleg|flip|instrumental|dub)(?: [([](?:mixdown|master|final|free (?:dl|download))\b[^()[\]]*[)\]])?$/i.test(
      part,
    ) ||
    /^\d{1,3}[.)]? .+[([][^()[\]]*\b(?:mix|remix|edit|vip|bootleg)[)\]]$/i.test(
      part,
    )
  );
}

// The matching tag and basename fix the boundary. These checks only
// authorize removing that prefix, never splitting or rewriting the suffix.
function confirmedEdition(value: string, known?: KnownArtists) {
  const [first, ...rest] = value.split(separator);
  const base = unwrapped(first);
  if (rest.length) {
    if (
      rest.length !== 1 ||
      !usableTitle(base) ||
      incompleteCredit.test(base) ||
      known?.has(artistKey(base))
    )
      return false;
    return editionSuffix(first, base, rest[0]);
  }
  const name = /^(.*) (?:vip|live|instrumental|dub)$/i.exec(base)?.[1];
  return (
    !!name &&
    usableTitle(name) &&
    !incompleteCredit.test(name) &&
    !known?.has(artistKey(name)) &&
    !/^(?:original|extended|radio|club|guest|special|official|studio|vocal|main)$/i.test(
      name,
    )
  );
}

function plausibleTitle(
  value: string,
  tagged: boolean,
  confirmed: boolean,
  known?: KnownArtists,
) {
  const plain = unwrapped(value);
  if (
    !plain ||
    /[()[\]]/.test(plain) ||
    /^[-~_]|[-~_]$/.test(value) ||
    /^(?:remix|rmx|mix|edit) by |[([]\s*(?:feat(?:uring)?|ft)?\.?\s*[)\]]/i.test(
      value,
    )
  )
    return false;
  if (confirmed && confirmedEdition(value, known)) return true;
  if (
    !usableTitle(value) ||
    !usableTitle(plain) ||
    incompleteCredit.test(plain)
  )
    return false;
  const parts = plain.split(divider);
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

type FilenameAgreement = ReturnType<typeof filenameEvidence>;
function confirmedCredit(
  credit: string,
  artist: string,
  agrees: FilenameAgreement,
  known?: KnownArtists,
) {
  if (!agrees || !credit) return false;
  if (printedCredit(credit) === printedCredit(artist)) return true;
  return (
    agrees === "artist" &&
    known?.get(artistKey(credit)) !== null &&
    known?.get(artistKey(artist)) !== null &&
    joinedCredit(credit) === joinedCredit(artist)
  );
}

// A known spelling can justify review without authorizing a display change.
function creditMatch(
  credit: string,
  pair: NonNullable<ReturnType<typeof splitCredit>>,
  agrees: FilenameAgreement,
  known?: KnownArtists,
) {
  if (confirmedCredit(credit, pair.artist, agrees, known)) return "exact";
  const key = folded(pair.artist);
  if (!credit || folded(credit) === key)
    return !pair.spelling || pair.spelling === key ? "exact" : "alias";
  if (pair.spelling && artistKey(credit) === artistKey(pair.artist))
    return "alias";
}

function validPair(
  artist: string,
  marker: string,
  credit: string,
  name: string,
) {
  if (!credit || ((!artist || marker) && !usableCredit(credit))) return false;
  if (artist) return true;
  return (
    !/(?:^| )(?:remix|rmx|bootleg|edit|vip)$/i.test(credit) &&
    !/^\d+$/.test(name)
  );
}

function conflictingMarkers(a: string, b: string) {
  return a && b && a !== b;
}

function reviewPair(
  raw: string,
  artist: string,
  id: string,
  known?: KnownArtists,
  filenameAgrees?: FilenameAgreement,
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
    const match = creditMatch(credit, pair, filenameAgrees, known);
    if (!match) break;
    if (conflictingMarkers(marker, part.marker)) return;
    marker ||= part.marker;
    credit ||= pair.artist;
    supported ||= !!pair.spelling;
    marked &&= pair.marked && match === "exact";
    repeats++;
    name = pair.title;
  }
  if (!repeats || !validPair(artist, tag.marker, credit, name)) return;
  if (!plausibleTitle(name, !!artist, !!filenameAgrees && marked, known))
    return;
  return { artist: credit, title: name, marker, supported, repeats, marked };
}

function duplicatedArtist(artist: string, expected: string) {
  const parts = artist.split(divider);
  const key = folded(expected);
  return parts.length === 2 && parts.every((p) => folded(p) === key);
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
  const duplicate = duplicatedArtist(artist, source.artist);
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

// An underscore alone needs the same complete name on two other local
// tracks, with no competing match for the unbroken artist name.
function indexedFile(
  stem: string,
  artist: string,
  title: string,
  index: KnownArtists,
) {
  const evidence = index.get(artistKey(artist));
  if (!evidence || evidence.onlyId || evidence.spelling !== folded(artist))
    return false;
  if (
    stripPrefix(stem).value !== `${artist}_${title}` ||
    /^(?:[+&]|(?:x|and|ft|feat|featuring|vs)\b)/i.test(title)
  )
    return false;
  let name = artist;
  for (const word of title.split(/\p{Zs}+/u)) {
    name += ` ${word}`;
    if (index.has(artistKey(name))) return false;
  }
  return true;
}

function matchingFilename(name: string, file: string, stem: string) {
  if (!stem) return;
  const normalized = folded(name);
  if (folded(file) === normalized) return "file";
  if (folded(stem) === normalized) return "stem";
}

function creditSource(
  song: Song,
  artist: string,
  title: string,
  known?: KnownArtists,
) {
  const path = song.path ?? "";
  const source = audioFile(path);
  if (!source) return;
  const file = source.file,
    stem = source.stem.trim();
  if (stem && storeConflict(song, stripPrefix(stem).marker)) return;
  const tag = missingCredit.test(artist) ? "" : artist;
  if (placeholder.test(tag)) return;
  const name = placeholder.test(title) ? "" : title;
  const match = matchingFilename(name, file, stem);
  const fileTitle = !!match;
  const standalone = !path && audioExtension.test(name) && !/[\\/]/.test(name);
  // The file corroborates the tag. Preserve the tag's own case and accents.
  const raw =
    standalone || match === "file" ? name.replace(audioExtension, "") : name;
  const index = known && publicLocal(song) ? known : undefined;
  return { stem, tag, name, raw, index, fileTitle, standalone, id: song.id };
}

type CreditSource = NonNullable<ReturnType<typeof creditSource>>;
type ReviewedPair = NonNullable<ReturnType<typeof reviewPair>>;

function conflictsWithFile(
  { stem, tag, id, index }: CreditSource,
  pair: ReviewedPair,
) {
  const other = reviewPair(stem, "", id, index);
  if (!other)
    return (
      !!tag &&
      separator.test(stem) &&
      printedCredit(stem.split(separator)[0]) === printedCredit(tag)
    );
  return (
    folded(other.title) !== folded(pair.title) ||
    artistKey(other.artist) !== artistKey(pair.artist) ||
    !!conflictingMarkers(other.marker, pair.marker)
  );
}

function pairFromFile({ stem, fileTitle, name, tag, id, index }: CreditSource) {
  if (!stem || fileTitle || (name && tag && !stripPrefix(tag).marker)) return;
  const pair = reviewPair(stem, tag, id, index);
  if (!pair || (name && folded(name) !== folded(pair.title))) return;
  return { pair, titleAgrees: !!name };
}

function choosePair(source: CreditSource) {
  const { raw, stem, tag, fileTitle, id, index, standalone } = source;
  const agrees = filenameEvidence(raw, stem, tag, fileTitle);
  const pair = raw ? reviewPair(raw, tag, id, index, agrees) : undefined;
  if (!pair || (!tag && !fileTitle && !standalone && !pair.supported))
    return pairFromFile(source);
  if (stem && !fileTitle && !agrees && conflictsWithFile(source, pair)) return;
  return { pair, titleAgrees: false };
}

function ambiguousPair(
  { tag, name, index, raw }: CreditSource,
  pair: ReviewedPair,
) {
  if (!tag && !name && !pair.supported && (pair.marker || pair.repeats > 1))
    return true;
  return (
    (!tag || !pair.marked) &&
    index &&
    (index.has(artistKey(raw)) || index.has(artistKey(pair.title)))
  );
}

function reasonForPair(
  { tag, name, fileTitle, standalone }: CreditSource,
  pair: ReviewedPair,
  titleAgrees: boolean,
) {
  if (pair.marker)
    return /^\d{1,3}$/.test(pair.marker)
      ? "Track number and repeated artist"
      : "Catalog number and artist";
  if (tag && name && !titleAgrees) return "Artist repeated in title";
  if (!fileTitle && !titleAgrees && name && !standalone)
    return "Known artist in title";
  return "Artist and title from filename";
}

function displaySafe(
  { tag, fileTitle, index, stem }: CreditSource,
  pair: ReviewedPair,
  titleAgrees: boolean,
) {
  if (pair.marked) return !!tag || titleAgrees || pair.supported;
  return (
    !tag &&
    fileTitle &&
    !!index &&
    indexedFile(stem, pair.artist, pair.title, index)
  );
}

function localCredits(
  song: Song,
  artist: string,
  title: string,
  known?: KnownArtists,
) {
  const source = creditSource(song, artist, title, known);
  if (!source) return;
  const { tag, name, stem, index } = source;
  const repeated = repeatedTag(tag, name, stem, song.id, index);
  if (repeated) return repeated;

  const selected = choosePair(source);
  if (!selected) return;
  const { pair, titleAgrees } = selected;
  if (ambiguousPair(source, pair) || storeConflict(song, pair.marker)) return;
  return {
    artist: pair.artist,
    title: titleAgrees ? name : pair.title,
    safe: displaySafe(source, pair, titleAgrees),
    reason: reasonForPair(source, pair, titleAgrees),
  };
}

function safeText(value: string) {
  return value.length <= 1024 && !unsafe.test(value);
}

/** A local suggestion only. Never change the file, source tags or track ID. */
export function cleanupMetadata(song: Song, known?: KnownArtists): Proposal {
  const result: Proposal = { reasons: [] };
  const originalArtist = song.artist ?? "";
  const originalTitle = song.title ?? "";
  if (song.remote || !safeText(originalArtist) || !safeText(originalTitle))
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
