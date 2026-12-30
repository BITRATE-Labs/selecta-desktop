import type { Song } from "./library-data";

export const sourceLabels = {
  release: "Release",
  upload: "Artist upload",
  giveaway: "Free download",
  pack: "Track pack",
  subscription: "Membership",
  dubplate: "Dubplate",
} as const;
type Kind = keyof typeof sourceLabels;
export type SourceHint = { label: string; from: string };
export type SharedCredit = {
  kind: Kind;
  site: string;
  count: number;
  mine: boolean;
  url: string;
};

export function allowsResearch(song: Song) {
  return !(
    song.privateTrack ||
    song.privateList ||
    song.inheritedLock ||
    song.friendPlay ||
    song.supplier ||
    song.roomContribution ||
    song.away ||
    (song.remote && !song.vaultFile)
  );
}

// Only literal source labels count. A missing catalogue entry tells us
// nothing about how an artist distributed a track.
const signals: [string, RegExp][] = [
  [
    "Dubplate",
    /^(?:(?:exclusive|unreleased|private|special) )?dub ?plates?(?: (?:pack|exclusive|only|version|vip))?$/i,
  ],
  [
    "Patreon",
    /^(?:patreon(?: (?:exclusive|only|release|pack|reward|tier \d+))?|exclusive (?:to|on) patreon)$/i,
  ],
  ["Free download", /^(?:free (?:dl|download|downloads)|giveaway)$/i],
  [
    "Track pack",
    /^(?:(?:.+ )?(?:dubplates?|track|tune|edit|dj|patreon|remix|vip|free|bootleg|exclusive) pack(?: (?:vol\.? ?)?\d+)?|pack \d+)$/i,
  ],
  ["SoundCloud", /^soundcloud(?: (?:free dl|download|exclusive))?$/i],
  ["Bandcamp", /^bandcamp(?: (?:download|exclusive))?$/i],
];

export function localSourceHints(song: Song): SourceHint[] {
  if (song.remote || song.away || song.supplier || song.roomContribution)
    return [];
  const seen = new Map<string, string>();
  const keep = (label: string, from: string) => {
    if (!seen.has(label)) seen.set(label, from);
  };
  const check = (raw: string, from: string, literal = false) => {
    const text = raw
      .slice(0, 512)
      .replace(/[_\s]+/g, " ")
      .trim();
    const phrases = Array.from(
      text.matchAll(/[[(]([^[\]()]{1,64})[\])]/g),
      (m) => m[1].trim(),
    );
    if (literal && text.length <= 80) phrases.push(text);
    for (const [name, pattern] of signals)
      if (phrases.some((phrase) => pattern.test(phrase))) keep(name, from);
  };
  if (song.beatport) keep("Beatport", "Store match");
  check(song.title, "Title");
  for (const fields of [song.meta, song.source?.fields]) {
    if (!fields) continue;
    for (const key of [
      "Grouping",
      "Group",
      "Label",
      "Album",
      "Publisher",
      "Comments",
      "Comment",
    ]) {
      const value = fields[key];
      if (typeof value === "string") check(value, key, true);
    }
  }
  const [file, folder] = song.path.split(/[\\/]/).reverse();
  if (file) check(file.replace(/\.[^.]+$/, ""), "File name");
  if (folder) check(folder, "Folder", true);
  return Array.from(seen, ([label, from]) => ({ label, from }));
}

export function catalogueQuery(artist: string, title: string) {
  const value = [artist.trim(), title.trim()].filter(Boolean).join(" ");
  if (
    !title.trim() ||
    Array.from(value).length > 256 ||
    /[\\@\p{Cc}\p{Bidi_Control}]|:\/\/|(?:^|\s)(?:[a-z]:|~)?\/\S|\.(?:wav|mp3|ogg|aiff?|flac|m4a|opus)$/iu.test(
      value,
    )
  )
    return "";
  return value;
}

function matchingSite(url: string, site: string) {
  try {
    const page = new URL(url);
    return (
      page.protocol === "https:" &&
      !page.username &&
      !page.password &&
      !page.port &&
      (page.hostname === site || page.hostname.endsWith("." + site))
    );
  } catch {
    return false;
  }
}
// These links are text in the desk. Follow them on the review page, where
// Selecta checks the public source URL policy again.
export function sharedCredits(rows: unknown): SharedCredit[] {
  if (!Array.isArray(rows)) throw Error("Source credits unavailable");
  return rows.filter(
    (r): r is SharedCredit =>
      !!r &&
      Object.hasOwn(sourceLabels, r.kind) &&
      typeof r.site === "string" &&
      /^[a-z0-9.-]{1,128}$/i.test(r.site) &&
      typeof r.url === "string" &&
      matchingSite(r.url, r.site) &&
      typeof r.mine === "boolean" &&
      Number.isSafeInteger(r.count) &&
      r.count > 0,
  );
}
