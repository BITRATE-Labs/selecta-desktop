import type { Library, Song } from "./library-data";
import { borrowedCopy } from "./room-copies.ts";
import { gridHint } from "./room-cues.ts";
import { taggable } from "./track-tags.ts";

export function canRevealTrack(song: Song, lib: Library) {
  return (
    taggable(song) &&
    !!song.path &&
    !song.vaultEntry &&
    !song.friendPlay &&
    !song.room_row &&
    song.supplier === undefined &&
    !borrowedCopy(song) &&
    !lib.demos.includes(song.id) &&
    !lib.practice?.includes(song.id)
  );
}

export function canReanalyze(song: Song, lib: Library) {
  return canRevealTrack(song, lib) && !song.nativeRow && !song.source;
}

export function reanalysisStatus(
  song: Song,
  queued: boolean,
  running: boolean,
  paused: boolean,
) {
  if (queued) {
    if (paused) return "Reanalysis queued. Track analysis is paused.";
    return running ? "Reanalyzing…" : "Reanalysis queued";
  }
  if (song.onGrid ?? (song.has_grid || !!song.marks.grid)) return;
  if (song.meta?.GridAnalysis?.startsWith("uncertain"))
    return gridHint(song, false);
  if (song.tagged)
    return "Tempo only. Automatic phrase markers need a beatgrid.";
  return "No beatgrid yet";
}
