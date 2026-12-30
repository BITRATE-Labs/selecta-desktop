import type { Song } from "./api";
import { creditGaps } from "./metadata-cleanup.ts";
import { displayed } from "./display-credits.ts";
import { titleParts } from "./track-columns.ts";

export function emptyHealth() {
  return {
    tracks: 0,
    credits_cleaned: 0,
    artist_missing_before: 0,
    artist_missing_after: 0,
    artist_repeated_before: 0,
    artist_repeated_after: 0,
    versions_labeled: 0,
    plain_mixes_hidden: 0,
    model_checked: 0,
  };
}
export type LibraryHealth = ReturnType<typeof emptyHealth>;

const fold = (s: string) =>
  s
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "");
function repeated(song: Song) {
  const name = fold(song.artist || "");
  if (!name) return false;
  const prefix = /^(.{1,160}?)(?:\s[-\u2013\u2014]\s|_-_| \| )(.+)$/u.exec(
    song.title,
  );
  return !!prefix && fold(prefix[1]) === name;
}

export function countTrack(
  stats: LibraryHealth,
  raw: Song,
  projected: Song,
  reviewed: boolean,
) {
  if (
    !raw.id ||
    raw.remote ||
    raw.away ||
    raw.friendPlay ||
    raw.roomContribution ||
    raw.unavailable ||
    raw.vaultEntry
  )
    return;
  const view = displayed(projected);
  const title = titleParts(projected);
  stats.tracks++;
  if (view.title !== raw.title || view.artist !== raw.artist)
    stats.credits_cleaned++;
  if (creditGaps(raw).artist) stats.artist_missing_before++;
  if (creditGaps(view).artist) stats.artist_missing_after++;
  if (repeated(raw)) stats.artist_repeated_before++;
  if (repeated(view)) stats.artist_repeated_after++;
  if (title.detail) stats.versions_labeled++;
  if (title.versions.some((v) => /^(?:original|extended)\s+mix$/i.test(v)))
    stats.plain_mixes_hidden++;
  if (reviewed) stats.model_checked++;
}
