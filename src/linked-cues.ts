import type { Marks, Song } from "./api";
import { cues } from "./markers.ts";

type Positions = Record<string, [number, number | null]>;
type Pin = { original: number; beat: number };
export type CueTiming = {
  first: number;
  bpm: number;
  pins: Record<string, [Pin, Pin | null]>;
};
export type LinkedCues = {
  original: Positions;
  current: Positions;
  suggested: Positions | null;
};

/** Mirror Timing::positions for a grid that is still being edited. Always
 * project from the source beat index, including across a second correction. */
export function projectCues(
  timing: CueTiming | undefined,
  marks: Marks,
  length: number,
) {
  if (!timing || !Number.isFinite(marks.grid) || !(length > 0)) return;
  const ratio = marks.bpm / timing.bpm;
  if (!(ratio >= 0.98 && ratio <= 1.02)) return;
  const step = 2880000 / marks.bpm;
  const distance = (timing.first - marks.grid) / step;
  // Rust rounds ties away from zero. JS Math.round(-0.5) would skip a beat.
  const first =
    marks.grid + Math.sign(distance) * Math.round(Math.abs(distance)) * step;
  const frame = (pin: Pin) => Math.round(first + pin.beat * step);
  const positions: Positions = {};
  for (const [key, [start, stop]] of Object.entries(timing.pins)) {
    const at = frame(start);
    const end = stop && frame(stop);
    positions[key] =
      at >= 0 && at < length && (end == null || (end > at && end <= length))
        ? [at || 0, end]
        : [start.original, stop?.original ?? null];
  }
  return positions;
}

/** Show exactly the visible points affected by a native grid choice. A
 * user's saved pads and notes always take precedence over linked points. */
export function linkedCues(
  song: Song,
  marks: Marks,
  target: keyof LinkedCues | Positions,
) {
  const positions =
    typeof target === "string" ? song.linked_cues?.[target] : target;
  if (!positions || !song.source || "roomGrid" in song || song.remote) return;
  const visible = new Set(
    cues(song)
      .filter((c) => c.imported)
      .map((c) => c.key),
  );
  const mine = song.mine;
  const pinned = (field: string) =>
    mine?.manual &&
    !mine.follows_linked?.includes(field) &&
    (!mine.pinned?.length || mine.pinned.includes(field));
  const next = { ...marks };
  let count = 0;
  let halfBeat = 0;
  const points = song.source.cues.map((cue) => {
    const position = positions[cue.key];
    if (!position || !visible.has(cue.key)) return cue;
    const [at, end] = position;
    if (cue.at === at && (cue.end ?? null) === end) return cue;
    count++;
    const beats = ((cue.at - at) * marks.bpm) / 2880000;
    if (Math.abs(beats - Math.round(beats)) >= 0.45) halfBeat++;
    if (!pinned("cue") && marks.cue === cue.at) next.cue = at;
    if (
      !pinned("drop") &&
      !mine?.phrases &&
      marks.drop > 0 &&
      marks.drop === cue.at &&
      cue.name?.toLowerCase() === "drop"
    )
      next.drop = at;
    return { ...cue, at, end };
  });
  if (count)
    return {
      count,
      halfBeat,
      marks: next,
      song: { ...song, source: { ...song.source, cues: points } },
    };
}
