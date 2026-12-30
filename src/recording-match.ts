// One rule for "is this the same recording?", from tags and codes alone.
// Tests/recording-cases.json holds the cases. The website and the native
// importer read names the same way and pass the same file.
export type Recording = {
  title?: string;
  mix?: string;
  artist?: string;
  seconds?: number;
  beatport?: string;
  spotify?: string;
  tidal?: string;
  isrc?: string;
};

const plain = (text = "") =>
  text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .normalize("NFC")
    .toLowerCase();
export const words = (text?: string) =>
  plain(text)
    .replace(/&/g, "and")
    .replace(/[^\p{L}\p{N}]/gu, "");

// Guests move between the title, the mix and the artist from store to store.
const guests = (text: string) =>
  text
    .replace(/[([]\s*(?:feat|ft|featuring)\b[^)\]]*[)\]]/g, " ")
    .replace(/(?:^|\s)(?:feat|ft|featuring)\b.*?(?=\s[-–]\s|[([]|$)/, " ");

/** The title with its version. "Original Mix" is the only version left out. */
export function titleKey(name?: string, mix?: string) {
  const text = words(
    guests(plain(name)).replace(/([([][^)\]]*[)\]])(?:\s*\1)+/g, "$1"),
  );
  const version = words(guests(plain(mix)));
  const key = (text.endsWith(version) ? text : text + version).replace(
    /originalmix$/,
    "",
  );
  return /^(?:unknown(?:title)?|untitled|track\d+|rekordboxtrack\d+|streamingtrack)$/.test(
    key,
  )
    ? ""
    : key;
}

/** Each credited name, without a store's "(UK)" or "(2)" after it. */
export function artistKeys(artist?: string) {
  const names = plain(artist)
    .replace(/\s\((?:[a-z]{2,3}|\d+)\)/g, "")
    .split(/[,;&+/]|\s(?:feat|ft|featuring|vs|x|and)\b\.?\s/)
    .map(words);
  return new Set(
    names.filter(
      (name) => name && !/^(?:unknown|various)(?:artists?)?$/.test(name),
    ),
  );
}

const codes = ["beatport", "spotify", "tidal", "isrc"] as const;
/** Without its dashes, or nothing if it isn't one. */
export function recordingCode(value?: string) {
  const code = value?.replace(/[- ]/g, "").toUpperCase();
  return code && /^[A-Z]{2}[A-Z\d]{3}\d{7}$/.test(code) ? code : undefined;
}
const codeOf = (r: Recording, kind: (typeof codes)[number]) =>
  kind === "isrc" ? recordingCode(r.isrc) : r[kind];

// The code both sides know, or false when one of them contradicts the other.
function sharedCode(a: Recording, b: Recording) {
  let shared: (typeof codes)[number] | undefined;
  for (const kind of codes) {
    const x = codeOf(a, kind),
      y = codeOf(b, kind);
    if (!x || !y) continue;
    if (x !== y) return false;
    shared ??= kind;
  }
  return shared;
}
function creditsMeet(a: Recording, b: Recording) {
  const names = artistKeys(b.artist);
  return [...artistKeys(a.artist)].some((name) => names.has(name));
}

/**
 * "code": a shared store or recording code. "details": the title, version,
 * length and an artist agree. "names": those without both lengths, which is
 * only enough to suggest a copy.
 */
export function compareRecordings(a: Recording, b: Recording) {
  const shared = sharedCode(a, b);
  const apart =
    a.seconds && b.seconds ? Math.abs(a.seconds - b.seconds) : undefined;
  if (shared === false) return;
  if (apart && apart > 2) return;
  if (shared === "beatport") return "code";
  const x = titleKey(a.title, a.mix),
    y = titleKey(b.title, b.mix);
  if (shared) return !x || !y || x === y ? "code" : undefined;
  if (!x || x !== y || !creditsMeet(a, b)) return;
  return apart === undefined ? "names" : "details";
}
export type Agreement = ReturnType<typeof compareRecordings>;

/** The copy to play in place of `wanted`: a shared code first, then the
 * nearest length. Copies this close are encodings of one recording. */
export function bestCopy<T>(
  wanted: Recording,
  copies: Iterable<T>,
  read: (copy: T) => Recording,
) {
  let best: { copy: T; rank: number } | undefined;
  for (const copy of copies) {
    const file = read(copy);
    const agreement = compareRecordings(wanted, file);
    if (agreement !== "code" && agreement !== "details") continue;
    const apart = Math.abs((wanted.seconds || 0) - (file.seconds || 0));
    const rank = agreement === "code" ? 0 : 1 + apart;
    if (!best || rank < best.rank) best = { copy, rank };
  }
  return best?.copy;
}
