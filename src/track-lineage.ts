import type { Song } from "./api";
import { displayed } from "./display-credits.ts";

export type TrackVersion = {
  kind: string;
  artists: string[];
  label: string;
  source: "title" | "mix" | "remixer" | "filename";
};
export type TrackLineage = {
  originalTitle: string;
  originals: string[];
  guests: string[];
  contributors: string[];
  versions: TrackVersion[];
};

type Input = Pick<Song, "artist" | "title"> &
  Partial<Pick<Song, "meta" | "path">>;
const norm = (s: string) =>
  s.trim().normalize().toLowerCase().replace(/\s+/g, " ");
const feature = /(?:^|\s+)(?:feat(?:uring)?|ft)\.?\s+/i;
const placeholder =
  /^(?:unknown(?: artist)?|various(?: artists)?|n\/a|v\.?a\.?|-|soundcloud|beatport)$/i;
const names = (list: string[]) => [
  ...new Map(
    list.filter((s) => s && !placeholder.test(s)).map((s) => [norm(s), s]),
  ).values(),
];

export function splitArtists(value: string) {
  return names(
    value
      .split(/\s*[,;]\s*|\s+(?:&|x|vs\.?)\s+/iu)
      .map((s) => s.trim())
      .filter((s) => s.length <= 160),
  );
}

function version(
  label: string,
  source: TrackVersion["source"],
): TrackVersion | null {
  const clean = label.trim();
  const m =
    /^(?:(.+?)\s+)?(vip remix|re[- ]?edit|remix|rmx|edit|bootleg|flip|ref[ií]x|rework|mash[- ]?up|vip|mix|dub)(?:\s+v(?:er(?:sion)?)?\.?\s*\d+(?:\.\d+)*)?(?:\s*,\s*\d+(?:\.\d+)?(?:\s*(?:khz|bit|k))?)*(?:\s*,?\s*v\d+(?:\.\d+)*)?$/i.exec(
      clean,
    );
  if (!m) return null;
  const kind = m[2]
    .toLowerCase()
    .replace(/^rmx$/, "remix")
    .replace(/^re[- ]?edit$/, "edit")
    .replace(/^mash[- ]?up$/, "mashup");
  const credit = (m[1] ?? "").replace(/['’]s$/i, "").trim();
  if (/^original$/i.test(credit) && kind === "mix") return null;
  const descriptor =
    /^(?:(?:original|extended|club|radio|short|long|clean|dirty|explicit|instrumental|vocal|dub|vip|main|festival|album|single|bonus|alternate|alternative|special|full|promo|official|intro|outro|dj|dance|bass|house|drum and bass|dnb|uk|12"|7")\s*)+$/i;
  const artists =
    descriptor.test(credit) || /[()[\]{}]/.test(credit)
      ? []
      : splitArtists(credit);
  return { kind, artists, label: clean, source };
}

function sameVersion(a: TrackVersion, b: TrackVersion) {
  return (
    a.kind === b.kind &&
    a.artists.length === b.artists.length &&
    (a.artists.length
      ? a.artists.every((artist, i) => norm(artist) === norm(b.artists[i]))
      : norm(a.label) === norm(b.label))
  );
}

function parseTitle(text: string, source: TrackVersion["source"]) {
  const versions: TrackVersion[] = [],
    guests: string[] = [];
  let original = text.trim();
  // Work backwards to keep an edit of a remix distinct from a remix of an edit.
  for (let n = 0; n < 12; n++) {
    const suffix = /(?:\(([^()]+)\)|\[([^[\]]+)\])\s*$/u.exec(original);
    if (!suffix) break;
    const label = (suffix[1] ?? suffix[2]).trim();
    const tag = version(label, source);
    if (tag) versions.unshift(tag);
    else if (feature.test(label) && feature.exec(label)?.index === 0)
      guests.unshift(...splitArtists(label.replace(feature, "")));
    else if (
      !/^(?:original mix|lossless|\d+(?:\.\d+)?\s*(?:k?hz|kbps|bit)|v\d+)$/i.test(
        label,
      )
    )
      break;
    original = original.slice(0, suffix.index).trim();
  }
  const split = original.split(feature);
  original = split.shift()?.trim() || text.trim();
  guests.push(...split.flatMap(splitArtists));
  return { original, versions, guests };
}

const artistDivider = /\s+[-\u2013\u2014]\s+/u;
function withoutArtist(text: string, artist: string) {
  const separator = artistDivider.exec(text);
  const prefix =
    separator && text.slice(0, separator.index).replace(/^\d{1,3}[.)]\s+/, "");
  return prefix && norm(prefix) === norm(artist)
    ? text.slice(separator!.index + separator![0].length).trim()
    : text;
}

function fromFile(
  song: Input,
  originalTitle: string,
  versions: TrackVersion[],
) {
  if (
    !song.path ||
    !song.artist ||
    !originalTitle ||
    !/\.(?:flac|wav|aiff?|mp3|m4a|ogg|opus|aac)$/i.test(song.path)
  )
    return;
  const stem = song.path
    .split(/[\\/]/)
    .pop()!
    .replace(/\.[^.]+$/, "")
    .trim();
  const title = withoutArtist(stem, song.artist);
  if (title === stem || !/[[(]/.test(title)) return;
  const file = parseTitle(title, "filename");
  if (!file.versions.length || !file.original) return;
  // Some tags flatten only the final remix into plain text. Recover the missing
  // intermediate credits only when the artist, base title and final version agree.
  const last = file.versions[file.versions.length - 1];
  const flat =
    !versions.length &&
    norm(originalTitle) === norm(file.original + " " + last.label);
  if (!flat && norm(originalTitle) !== norm(file.original)) return;
  if (versions.length) {
    const offset = file.versions.length - versions.length;
    if (
      offset <= 0 ||
      !versions.every((v, i) => sameVersion(v, file.versions[i + offset]))
    )
      return;
    return {
      original: file.original,
      versions: [...file.versions.slice(0, offset), ...versions],
    };
  }
  return file;
}

function parse(song: Input): TrackLineage {
  const artist = song.artist?.trim() ?? "";
  const parts = artist.split(feature);
  const originals = splitArtists(parts.shift() ?? "");
  const title = parseTitle(
    withoutArtist(song.title?.trim() ?? "", artist),
    "title",
  );
  const guests = names([...parts.flatMap(splitArtists), ...title.guests]);
  let versions = title.versions;
  const mix = song.meta?.Mix?.trim();
  if (mix) {
    const extra = version(mix.replace(/^\((.+)\)$/, "$1"), "mix");
    if (extra && !versions.some((v) => sameVersion(v, extra)))
      versions.push(extra);
  }
  const file = fromFile(song, title.original, versions);
  const originalTitle = file?.original ?? title.original;
  if (file) versions = file.versions;
  const remixers = splitArtists(song.meta?.Remixer ?? "");
  if (remixers.length) {
    const missing = remixers.filter(
      (a) => !versions.some((v) => v.artists.some((b) => norm(a) === norm(b))),
    );
    const last = versions[versions.length - 1];
    if (missing.length && last?.kind === "remix" && !last.artists.length) {
      last.artists = missing;
      last.source = "remixer";
    } else if (missing.length)
      versions.push({
        kind: "remix",
        artists: missing,
        label: "Remix",
        source: "remixer",
      });
  }
  return {
    originalTitle,
    originals,
    guests,
    versions,
    contributors: names([
      ...originals,
      ...guests,
      ...versions.flatMap((v) => v.artists),
    ]),
  };
}

const cache = new WeakMap<
  Input,
  {
    artist: string;
    title: string;
    mix?: string;
    remixer?: string;
    path?: string;
    value: TrackLineage;
  }
>();
export function lineageOf(input: Input): TrackLineage {
  const song = displayed(input);
  const { artist, title, path } = song,
    mix = song.meta?.Mix,
    remixer = song.meta?.Remixer;
  const old = cache.get(song);
  if (
    old &&
    old.artist === artist &&
    old.title === title &&
    old.path === path &&
    old.mix === mix &&
    old.remixer === remixer
  )
    return old.value;
  const value = parse(song);
  cache.set(song, { artist, title, path, mix, remixer, value });
  return value;
}
