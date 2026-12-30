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
  // In a named extended mix, "extended" describes the version, not the artist.
  const credit = (m[1] ?? "")
    .replace(/\s+extended$/i, kind === "mix" || kind === "remix" ? "" : "$&")
    .replace(/['’]s$/i, "")
    .trim();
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

const plainMix = /^(?:original|extended)\s+mix$/i;
const otherEdits =
  /^(?:instrumental|a ?cappella|extended|(?:extended|album|single|radio|dub|club|original|instrumental|live) version|(?:\d{4} )?remaster(?:ed)?(?: \d{4})?)$/i;

// Only an explicit tag or a recognized terminal credit can divide a title.
// Keep ordinary parentheses, collaborator credits and unmarked words intact.
function ending(text: string) {
  const group = /(?:\(([^()[\]]+)\)|\[([^()[\]]+)\])\s*$/u.exec(text);
  if (group)
    return { index: group.index, label: (group[1] ?? group[2]).trim() };
  const tail = /\s+[-\u2013\u2014]\s+([^()[\]\u2013\u2014-]+)$/u.exec(text);
  if (tail) return { index: tail.index, label: tail[1].trim() };
}

function confirmedEnding(text: string, tag?: string) {
  if (!tag || tag.length >= text.length) return;
  const index = text.length - tag.length;
  if (/\s/u.test(text[index - 1]) && norm(text.slice(index)) === norm(tag))
    return { index, label: text.slice(index) };
}
function mixLabel(label: string, tag?: string) {
  if (tag && norm(label) === norm(tag)) return true;
  if (feature.test(label)) return false;
  return (
    plainMix.test(label) || otherEdits.test(label) || !!version(label, "title")
  );
}

export function splitMixTitle(text: string, mix?: string) {
  let title = text.trim();
  const versions: string[] = [];
  const tag = mix?.trim().replace(/^\((.+)\)$/, "$1");
  for (let i = 0; i < 12; i++) {
    const part =
      ending(title) ??
      (!versions.length ? confirmedEnding(title, tag) : undefined);
    if (!part || !part.index || !part.label || part.label.length > 240) break;
    const { label, index } = part;
    if (!mixLabel(label, tag)) break;
    const core = title.slice(0, index).trim();
    if (!core || !/[\p{L}\p{N}\p{S}]/u.test(core)) break;
    versions.unshift(label);
    title = core;
  }
  const detail = versions
    .filter((v) => !plainMix.test(v))
    .map((v) => " (" + v + ")")
    .join("");
  return { title, versions, detail };
}

function parseTitle(text: string, source: TrackVersion["source"]) {
  const versions: TrackVersion[] = [],
    guests: string[] = [];
  let original = text.trim();
  // Work backwards to keep an edit of a remix distinct from a remix of an edit.
  for (let n = 0; n < 12; n++) {
    const suffix = ending(original);
    if (!suffix) break;
    const label = suffix.label;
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

function addRemixers(versions: TrackVersion[], remixer?: string) {
  const remixers = splitArtists(remixer ?? "");
  if (remixers.length) {
    const missing = remixers.filter((a) => {
      const key = norm(a);
      return !versions.some((v) => v.artists.some((b) => key === norm(b)));
    });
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
  addRemixers(versions, song.meta?.Remixer);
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
