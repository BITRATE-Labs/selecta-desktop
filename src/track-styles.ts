import type { Song } from "./api";

// Match whole tags. A title like "Jump Up" and a fast tempo aren't evidence.
const styles = new Map([
  ["jumpup", "Jump Up"],
  ["dancefloor", "Dancefloor"],
  ["liquid", "Liquid"],
  ["liquidfunk", "Liquid"],
  ["neurofunk", "Neurofunk"],
]);
const compact = (s: string) => s.trim().replace(/(?<=\w)[\s_-]+(?=\w)/g, "");
const parent = /\b(?:drum\s*(?:&|and|'?n'?)\s*bass|d\s*(?:&|n)\s*b)\b/g;

function tags(text: string, comment: boolean) {
  if (/\b(?:not|no|never|avoid|without|except|non)\b|[?!]|:\/\//.test(text))
    return [];
  const hashtags =
    text.startsWith("#") &&
    text.split(/[\s,;|]+/).every((word) => /^#[\w-]+$/.test(word));
  if (hashtags)
    return text.split(/[\s,;|]+/).map((word) => compact(word.slice(1)));
  if (comment) {
    // DJ notes often mention the genre of the *next* track.
    const field = /^(?:style|genre|subgenre|tag)s?\s*:\s*/.exec(text);
    if (!field) return [];
    text = text.slice(field[0].length);
  }
  return text.split(/[,;|]/).flatMap((value) => {
    const tag = value.trim().replace(/^#/, "");
    const parts = tag.replace(parent, "|dnb|").split(/[|>()/]|\s-\s/);
    return parts.map(compact).filter(Boolean);
  });
}

export function suggestStyles(song: Song): string[] {
  const existing = new Set<string>();
  const found = new Set<string>();
  let dnb = false;
  for (const fields of [song.meta, song.source?.fields]) {
    for (const [key, raw] of Object.entries(fields ?? {})) {
      if (
        typeof raw !== "string" ||
        !/^(?:genre|subgenre|styles?|grouping|(?:my)?tags?|comments?)$/i.test(
          key,
        )
      )
        continue;
      const value = raw
        .normalize("NFKC")
        .toLowerCase()
        .replace(/[‐‑‒–]/g, "-")
        .trim();
      if (fields === song.meta && key.toLowerCase() === "genre") {
        for (const label of value.split(/[,;|]/)) {
          const name = styles.get(compact(label));
          if (name) existing.add(name);
        }
      }
      for (const token of tags(value, /^comments?$/i.test(key))) {
        if (token === "dnb" || token === "neurofunk" || token === "liquidfunk")
          dnb = true;
        const name = styles.get(token);
        if (name) found.add(name);
      }
    }
  }
  return dnb ? [...found].filter((s) => !existing.has(s)) : [];
}
