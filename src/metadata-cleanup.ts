import type { Song } from "./api";

type Proposal = { title?: string; artist?: string; reasons: string[] };

// Compare complete credits literally. Punctuation, collaborator order and
// accents can distinguish artists. Keep the spelling of the original fields.
const folded = (s: string) => s.normalize().toLowerCase();
const separator = / +[-–—] +/;
const unsafe = /[\p{Cc}\p{Bidi_Control}\u200b]/u;
const placeholder =
  /^(?:unknown(?: artist)?|untitled|various artists|(?:track|disc|cd) *\d+|n\/a)$/i;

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
function removeArtistPrefix(artist: string, title: string) {
  const parts = title.split(separator);
  let remaining = title;
  for (const credit of parts) {
    if (folded(credit) !== folded(artist)) break;
    const boundary = remaining.match(separator);
    if (!boundary) break;
    remaining = remaining.slice(credit.length + boundary[0].length);
  }
  return remaining !== title && usableTitle(remaining) ? remaining : title;
}
/** Gaps where a credit can be proposed without contradicting a real tag. */
export function creditGaps(song: Song) {
  const title = song.title?.trim() ?? "",
    artist = song.artist?.trim() ?? "";
  const file = song.path?.split(/[\\/]/).pop() ?? "";
  const stem = file.replace(audioExtension, "");
  const numbered = isStoreNumber(song, title, stem);
  const missingArtist =
    !artist || /^(?:unknown(?: artist)?|n\/a)$/i.test(artist);
  const filenameTitle =
    missingArtist &&
    audioExtension.test(file) &&
    [file, stem].some((t) => folded(t) === folded(title)) &&
    /(?:[-–—_]|\s\/\s)/.test(stem);
  return {
    artist: missingArtist,
    title: !title || placeholder.test(title) || numbered || filenameTitle,
    filenameTitle,
  };
}
export function fromFilename(path: string, artist: string, title: string) {
  if (/^[a-z][\w+.-]*:\/\//i.test(path)) return;
  const file = path.split(/[\\/]/).pop() ?? "";
  if (file.length > 1024 || unsafe.test(file)) return;
  const stem = file.replace(audioExtension, "");
  if (stem === file) return;
  const parts = stem.split(separator);
  if (parts.length !== 2) return;
  const [credit, name] = parts.map((part) => part.trim());
  if (
    !/\p{L}/u.test(credit) ||
    credit.startsWith("[") ||
    placeholder.test(credit) ||
    /^(?:\[?\d+[.\] _-]|[A-Z]{2,}\d{3,}$)/i.test(credit) ||
    !usableTitle(name) ||
    /^\d+$/.test(name)
  )
    return;
  if (artist && folded(artist) !== folded(credit)) return;
  if (title && ![name, stem, file].some((t) => folded(t) === folded(title)))
    return;
  return {
    artist: artist || credit,
    title: folded(title) === folded(name) ? title : name,
  };
}

/** A review suggestion only. Never change the file, source tags or track ID. */
export function cleanupMetadata(song: Song): Proposal {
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
  const gaps = creditGaps(song);
  if (gaps.artist || gaps.title) {
    const pair = fromFilename(
      song.path ?? "",
      gaps.artist ? "" : artist,
      !title || placeholder.test(title) ? "" : title,
    );
    if (pair) {
      ({ artist, title } = pair);
      result.reasons.push("Artist and title from filename");
    }
  }
  if (artist && !placeholder.test(artist)) {
    const remaining = removeArtistPrefix(artist, title);
    if (remaining !== title) {
      title = remaining;
      result.reasons.push("Artist repeated in title");
    }
  }
  if (artist && artist !== originalArtist) result.artist = artist;
  if (title && title !== originalTitle) result.title = title;
  if (!result.reasons.length && (result.artist || result.title))
    result.reasons.push("Extra spaces");
  return result;
}
