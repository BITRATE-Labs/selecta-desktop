import type { LibraryHealth } from "./library-health.ts";
import type { CoverStats } from "./artwork-scan.ts";

export type LibraryReport = LibraryHealth & {
  artwork_files: number;
  artwork_checked: number;
  artwork_found: number;
  artwork_matched: number;
  artwork_failed: number;
  rules_version: number;
};

export const libraryFields: readonly (keyof LibraryReport)[] = [
  "tracks",
  "credits_cleaned",
  "artist_missing_before",
  "artist_missing_after",
  "artist_repeated_before",
  "artist_repeated_after",
  "versions_labeled",
  "plain_mixes_hidden",
  "model_checked",
  "artwork_files",
  "artwork_checked",
  "artwork_found",
  "artwork_matched",
  "artwork_failed",
  "rules_version",
];

// Only counts, with a fixed schema. No track, path, artist or provider identifiers.
export function validLibraryReport(row: LibraryReport) {
  return (
    !!row &&
    Object.keys(row).length === libraryFields.length &&
    libraryFields.every(
      (key) =>
        Object.hasOwn(row, key) &&
        Number.isSafeInteger(row[key]) &&
        row[key] >= 0 &&
        row[key] <= 10_000_000 &&
        (key === "rules_version" || row[key] <= row.tracks),
    ) &&
    row.tracks > 0 &&
    row.rules_version > 0 &&
    row.rules_version <= 1000 &&
    row.artwork_checked <= row.artwork_files &&
    row.artwork_matched + row.artwork_found + row.artwork_failed <=
      row.artwork_checked
  );
}
export function libraryReport(
  stats: LibraryHealth,
  art: CoverStats,
  version: number,
): LibraryReport {
  return {
    ...stats,
    artwork_files: art.files,
    artwork_checked: art.checked,
    artwork_found: art.embedded,
    artwork_matched: art.matched,
    artwork_failed: art.unreadable,
    rules_version: version,
  };
}
