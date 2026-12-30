import type { Song } from "./api";
import { displayed } from "./display-credits.ts";
import { lineageOf, type TrackLineage } from "./track-lineage.ts";
import { shownTitle } from "./track-columns.ts";

const field =
  /^(original|producer|guest|featured|remix|remixer|edit|editor|bootleg|flip|rework|mashup|vip|version|contributor|artist):(.+)$/iu;
const fold = (s: string) => s.normalize().trim().toLowerCase();
type Clause = { role: string; value: string; quoted: boolean };
function pool(line: TrackLineage, role: string) {
  switch (role) {
    case "artist":
    case "producer":
    case "original":
      return line.originals;
    case "guest":
    case "featured":
      return line.guests;
    case "contributor":
      return line.contributors;
    case "version":
      return line.versions.map((v) => v.label);
  }
  const kind = role === "remixer" ? "remix" : role === "editor" ? "edit" : role;
  return line.versions
    .filter(
      (v) => v.kind === kind || (kind === "remix" && v.kind === "vip remix"),
    )
    .flatMap((v) => v.artists);
}

export function creditQuery(search: string) {
  const words: string[] = [],
    clauses: Clause[] = [];
  for (const token of fold(search).match(/(?:[^\s"]+|"[^"]*"?)+/gu) ?? []) {
    const pair = field.exec(token);
    if (!pair) {
      words.push(token.replace(/^"|"$/g, ""));
      continue;
    }
    const value = pair[2].replace(/^"|"$/g, "").trim();
    if (value)
      clauses.push({
        role: pair[1],
        value,
        quoted: pair[2].startsWith('"') && pair[2].endsWith('"'),
      });
  }
  return {
    empty: !words.length && !clauses.length,
    matches(song: Song, other?: () => string) {
      let lineage: TrackLineage | undefined;
      if (clauses.length) {
        lineage = lineageOf(song);
        for (const { role, value, quoted } of clauses) {
          if (
            !pool(lineage, role).some((name) =>
              quoted ? fold(name) === value : fold(name).includes(value),
            )
          )
            return false;
        }
      }
      if (!words.length) return true;
      const view = displayed(song);
      let text = fold(view.artist + " " + shownTitle(view));
      if (view !== song)
        text += " " + fold(song.artist + " " + shownTitle(song));
      if (words.every((word) => text.includes(word))) return true;
      if (other) text += " " + fold(other());
      if (words.every((word) => text.includes(word))) return true;
      if (!song.meta?.Remixer && !song.path?.match(/[[(]/)) return false;
      lineage ??= lineageOf(song);
      text +=
        " " +
        fold(
          lineage.versions
            .map((v) => v.artists.join(" ") + " " + v.label)
            .join(" "),
        );
      return words.every((word) => text.includes(word));
    },
  };
}
export function filterCredit(role: string, name: string) {
  return role + ':"' + name.replaceAll('"', "") + '"';
}
