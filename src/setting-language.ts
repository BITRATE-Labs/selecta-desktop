// The settings vocabulary is small and local. Match ordinary descriptions
// after exact names and aliases have had a chance. Never infer a new value.
import type { Setting } from "./settings-registry";

const skip = new Set(
  "a an and are as at be can could do does don for from get give have how i if in is it its just like make me my of on off please should so some stop that the then this to turn want when whenever where which will with would you your thing sit".split(
    " ",
  ),
);

const groups = [
  "track tracks song songs tune tunes music",
  "waveform waveforms wave waves",
  "play plays playing played playback",
  "auto automatic automatically itself",
  "load loads loaded loading",
  "cue cues",
  "drop drops",
  "loop loops",
  "deck decks channel channels",
  "marker markers mark marks",
  "note notes",
  "begin begins beginning",
  "start starts started starting",
  "double doubleclick twice",
  "distance further farther far away space gap",
  "click clicks clicking clicked",
  "size bigger larger increase smaller decrease",
  "height taller shorter tall",
  "compact denser dense",
  "fader volume slider",
  "full max maximum",
  "sparkles sparkle sparks spark glitter",
  "solo alone myself",
  "controller hardware midi",
  "pulse pulsing glow glowing",
  "jump skip step cycle move",
  "next forward",
  "previous prev backward back",
  "sync synced synchronize",
  "label labels name names",
  "button buttons",
  "show display see hide",
  "practice practicing practise practising",
  "raise lift open",
  "zero closed down",
  "row rows",
  "playlist playlists",
  "library browser",
  "text font",
];
const alias = new Map(
  groups.flatMap((group) => {
    const words = group.split(" ");
    return words.map((word) => [word, words[0]] as const);
  }),
);
function terms(phrase: string) {
  const raw = phrase
    .toLowerCase()
    .replace(/['’](?:m|s|t|d|ll)\b/g, "")
    .split(/[^a-z0-9]+/);
  return [
    ...new Set(
      raw
        .filter((word) => word.length > 1 && !skip.has(word))
        .map((word) => alias.get(word) ?? word),
    ),
  ];
}

// One nearby key, skipped letter or transposition, for longer words only.
export function similar(a: string, b: string) {
  if (
    a.length < 5 ||
    b.length < 5 ||
    a[0] !== b[0] ||
    Math.abs(a.length - b.length) > 1
  )
    return false;
  if (a.length > b.length) return similar(b, a);
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  if (a.length < b.length) return a.slice(i) === b.slice(i + 1);
  return (
    a.slice(i + 1) === b.slice(i + 1) ||
    (a[i] === b[i + 1] &&
      a[i + 1] === b[i] &&
      a.slice(i + 2) === b.slice(i + 2))
  );
}

type Entry = { label: string[]; words: string[] };
const index = new WeakMap<Setting, Entry>();
function entry(row: Setting) {
  let cached = index.get(row);
  if (!cached) {
    const label = terms(row.label);
    if (label.includes("autoplay")) label.push("auto", "play");
    if (label.includes("track") && label.includes("info")) label.push("label");
    // Keep the original spelling too. A typo in "volume" must be compared
    // with "volume" even though the concept is indexed under "fader".
    const words = (row.label + " " + (row.words ?? "")).toLowerCase();
    cached = {
      label,
      words: [
        ...new Set([
          ...label,
          ...terms(words),
          ...words.split(/[^a-z0-9]+/).filter((w) => alias.has(w)),
        ]),
      ],
    };
    index.set(row, cached);
  }
  return cached;
}
function weight(word: string, { label, words }: Entry) {
  if (label.includes(word)) return 4;
  if (words.includes(word)) return 3;
  if (word.length > 3 && words.some((s) => s.startsWith(word))) return 2;
  return words.some((s) => similar(word, s)) ? 1 : 0;
}

export function descriptions<T extends Setting>(
  query: string,
  rows: readonly T[],
) {
  const tokens = terms(query.slice(0, 240));
  if (!tokens.length || tokens.length > 16) return [];
  const ranked: { row: T; score: number }[] = [];
  const needed =
    tokens.length < 4 ? tokens.length : Math.ceil(tokens.length * 0.7);
  for (const row of rows) {
    const data = entry(row);
    let score = 0,
      count = 0;
    for (const token of tokens) {
      const hit = weight(token, data);
      if (hit) count++;
      score += hit;
    }
    if (count >= needed) ranked.push({ row, score: score + count * 3 });
  }
  return ranked.sort((a, b) => b.score - a.score).map((r) => r.row);
}
