import type { Marks, Song } from "./api";
import { cues } from "./markers.ts";

type Positions = Record<string, [number, number | null]>;
export type LinkedCues = {
  original: Positions;
  current: Positions;
  suggested: Positions | null;
};

/** Show exactly the visible points affected by a native grid choice. A
 * user's saved pads and notes always take precedence over linked points. */
export function linkedCues(song: Song, marks: Marks, target: keyof LinkedCues) {
  const positions = song.linked_cues?.[target];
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
  const points = song.source.cues.map((cue) => {
    const position = positions[cue.key];
    if (!position || !visible.has(cue.key)) return cue;
    const [at, end] = position;
    if (cue.at === at && (cue.end ?? null) === end) return cue;
    count++;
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
      marks: next,
      song: { ...song, source: { ...song.source, cues: points } },
    };
}
