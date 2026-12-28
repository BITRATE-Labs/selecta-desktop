import type { Marks, PhraseMarker, Song } from "./api";
import { nearestBeat } from "./editor-time.ts";
import { plainMemory } from "./markers.ts";

// A deck can use a different grid from another copy of the same track.
// Keep the import exact and share one playback position with its phrase.
export function withMemoryBeats(
  song: Song,
  { grid, bpm }: Pick<Marks, "grid" | "bpm">,
  length: number,
  hz: number,
  preview?: readonly PhraseMarker[],
): Song {
  const source = song.source;
  if (!source?.cues.length || song.remote || "roomGrid" in song) return song;
  if (!preview && (!song.onGrid || !song.mine?.pinned?.includes("grid")))
    return song;
  const aligned = alignCues(
    source.cues,
    song.mine,
    preview ?? song.phrases ?? [],
    grid,
    (60 * hz) / bpm,
    length,
    hz,
  );
  if (!aligned.size && !source.memoryBeats) return song;
  return {
    ...song,
    source: { ...source, memoryBeats: aligned.size ? aligned : undefined },
  };
}

function alignCues(
  imported: NonNullable<Song["source"]>["cues"],
  mine: Song["mine"],
  rows: readonly PhraseMarker[],
  grid: number,
  beat: number,
  length: number,
  hz: number,
) {
  const window = Math.min(hz * 0.05, beat / 6);
  const near = (a: number, b: number) => Math.abs(a - b) <= window;
  const blocked = new Set(mine?.hidden);
  const local = mine?.cues ?? [];
  for (const c of local) blocked.add(c.key);
  const points = new Set(rows.map((p) => p.at));
  const bass = rows.flatMap((p) => (p.bass_at == null ? [] : [p.bass_at]));
  const aligned = new Map<number, number>();
  for (const cue of imported) {
    const target = destination(cue);
    if (target == null || occupied(cue, target)) continue;
    aligned.set(cue.at, target);
  }
  return aligned;

  function destination(cue: (typeof imported)[number]) {
    const { at } = cue;
    if (blocked.has(cue.key) || !plainMemory(cue)) return;
    if (at < 0 || at >= length) return;
    const frame = nearestBeat(at, grid, beat, length);
    if (!near(at, frame)) return;
    // The resolver and the grid can round a fractional frame differently.
    const target = [frame, frame - 1, frame + 1].find((f) => points.has(f));
    if (
      target == null ||
      target === at ||
      target < 0 ||
      target >= length ||
      !near(at, target)
    )
      return;
    return target;
  }

  function occupied(cue: (typeof imported)[number], target: number) {
    const { at } = cue;
    // A second pin can be a paired pad, a pickup, or a delayed bass hit.
    // Never absorb it, even when the pad itself is currently covered.
    const competes = (f: number) => near(f, target) || near(f, at);
    return (
      imported.some((other) => other !== cue && competes(other.at)) ||
      local.some((other) => competes(other.at)) ||
      rows.some((p) => p.at !== target && competes(p.at)) ||
      bass.some((f) => f !== target && competes(f))
    );
  }
}
