import type { Song } from "./library-data";
import { clock } from "./mix-labels.ts";
import type { Group } from "./mix-marks.ts";
import { historyTracks, sourceIndex } from "./playable-sources.ts";

const day = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
});

/** One row for every track of a mix, with its position, the others and theirs,
 * and the day. The tracks of one mix follow each other. */
export function mixRows(mixes: Group[], library: ReadonlyMap<string, Song>) {
  const points = mixes.flatMap((mix) => mix.map((point) => ({ mix, point })));
  const list = historyTracks(
    { ids: points.map(({ point }) => point.id) },
    "mixes",
    sourceIndex(library),
  );
  const titles = new Map(points.map(({ point }, i) => [point, list.tracks[i]]));
  const tracks = list.tracks.map((song, i): Song => {
    const { mix, point } = points[i];
    const others = mix
      .filter((p) => p !== point)
      .map((p) => titles.get(p)!.title + " " + clock(p.at));
    const when = point.when ? " · " + day.format(point.when) : "";
    const note = [clock(point.at), ...others].join(" + ") + when;
    return { ...song, mixRow: { mix, note } };
  });
  return { items: list.items, tracks };
}
