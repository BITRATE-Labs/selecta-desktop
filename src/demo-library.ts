import type { Library } from "./api";
import type { Playlist } from "./music";

// The packaged manifest lists matched pairs in performance order.
// IDs always come from this installation's exact encodes.
export const doubles = "practice-doubles";
export function practiceLists(lib: Library): Playlist[] {
  const study = lib.practice ?? [];
  if (study.length !== 20) return [];
  const core = lib.demos;
  const brakes = study.slice(0, 12);
  const lower = study.slice(12);
  const pair = (key: string, name: string, ids: string[]) => ({
    key: "practice-" + key,
    name,
    ids,
    folder: [],
  });
  return [
    pair("doubles", "Double drops", [...core, ...brakes]),
    pair(
      "tempo",
      "Tempo ladder",
      [...lower.slice().reverse(), ...brakes].sort((a, b) => bpm(a) - bpm(b)),
    ),
    pair("liquid", "Liquid", [...study.slice(0, 4), ...core.slice(0, 2)]),
    pair("jungle", "Jungle", [...study.slice(8, 12), ...core.slice(2)]),
    pair("rollers", "Rollers", [...study.slice(4, 8), ...core]),
    pair("breaks", "Breaks", lower.slice(0, 4)),
    pair("house", "House", lower.slice(4)),
    pair("straight", "174 BPM", [
      ...core,
      ...brakes.filter((id) => bpm(id) === 174),
    ]),
  ];
  function bpm(id: string) {
    return lib.songs.find((t) => t.id === id)?.marks.bpm ?? 0;
  }
}
