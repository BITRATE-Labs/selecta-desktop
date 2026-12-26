import type { Song } from "./api";
import { providerReference } from "./deck-drop.ts";
import type { Catalog } from "./music";

export function referenceRows(catalog: Catalog | undefined, track: string) {
  return (catalog?.playlists ?? [])
    .filter((list) => !Object.hasOwn(catalog?.selecta_links ?? {}, list.key))
    .flatMap((list) =>
      list.ids.flatMap((id, index) =>
        id === track ? [{ key: list.key, name: list.name, index }] : [],
      ),
    );
}

function words(text: string) {
  return text
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

type Match = {
  song: Song;
  reason: "Provider ID" | "Artist and title" | "Search";
};
export function referenceMatches(
  reference: Song,
  songs: Song[],
  text: string,
): Match[] {
  const provider = providerReference(reference.id);
  if (!provider) return [];
  const code = reference.id.split(":")[2];
  const artist = words(reference.artist);
  const title = words(reference.title);
  const labeled =
    artist &&
    artist !== words(provider) &&
    title &&
    title !== words(provider + " " + code);
  const query = words(text).split(" ").filter(Boolean);
  const filename = /\.(?:wav|mp3|flac|m4a|aac|ogg|aiff?|opus)$/i.test(
    text.trim(),
  );
  const exact: Match[] = [],
    matches: Match[] = [];
  for (const song of songs) {
    if (
      song.remote ||
      song.unavailable ||
      !song.path ||
      !/^(?:[a-z]:[\\/]|\/|\\\\)/i.test(song.path) ||
      (!song.nativeRow && !/^[a-f0-9]{64}$/i.test(song.id))
    )
      continue;
    if (query.length) {
      const file = song.path.split(/[\\/]/).pop() ?? "";
      const haystack = words(
        filename ? file : [song.title, song.artist, file].join(" "),
      );
      if (query.every((word) => haystack.includes(word)))
        matches.push({ song, reason: "Search" });
      if (matches.length === 8) break;
      continue;
    }
    const known =
      song.meta?.[provider + "ID"] ||
      (provider === "Beatport" ? song.beatport?.id : undefined);
    if (known) {
      if (known === code) exact.push({ song, reason: "Provider ID" });
    } else if (
      labeled &&
      words(song.title) === title &&
      words(song.artist) === artist
    ) {
      matches.push({ song, reason: "Artist and title" });
    }
  }
  return [...exact, ...matches].slice(0, 8);
}
