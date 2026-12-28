// Shared by the collection worker and the optional aggregate coverage test.
import type { Imported } from "./music";
import type { Song } from "./api";
import { isMemory } from "./markers.ts";
import { playCount } from "./library-catalog.ts";
export function nativeRows(items: Record<string, Imported>): Song[] {
  return Object.entries(items).map(([id, source]) => {
    const f = source.fields;
    const rate = Number(f.AverageBpm);
    const tagged = rate >= 30 && rate <= 360;
    const cue =
      source.cues.find((c) => c.kind === "cue" && isMemory(c)) ??
      source.cues.find((c) => c.kind === "cue");
    const drop = source.cues.find((c) => c.name.toLowerCase() === "drop");
    return {
      id,
      nativeRow: id,
      source,
      meta: f,
      path: f.Location || "",
      artist: f.Artist || "",
      title: f.Name || "Untitled",
      key: f.Tonality || "",
      unavailable: source.issue || undefined,
      tagged,
      localPlays: 0,
      sourcePlays: playCount(f.PlayCount),
      marks: {
        bpm: tagged ? rate : 120,
        grid: 0,
        cue: cue?.at ?? 0,
        drop: drop?.at ?? 0,
      },
    };
  });
}
