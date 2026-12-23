import type { Board, Song } from "./api";
import { displayKey, keyboardNotes, keyPairs, tempo } from "./music.ts";

// Follow the displayed value. Recommendations can use a fallback
// deck and coarser tempo, but either would be misleading on a master button.
export function masterFilters(
  board: Board,
  songs: (Song | undefined)[],
  effectiveBpm: number,
) {
  const i = board.tempo_master;
  if (i == null || !board.decks[i]?.length) return { key: "", tempo: "" };
  const d = board.decks[i];
  const key = displayKey(
    songs[i]?.key ?? "",
    true,
    d.key_pad ? keyboardNotes[d.key_pad - 1] : d.key_shift,
  );
  return {
    key: /^(?:[1-9]|1[0-2])[AB]$/.test(key) ? key : "",
    tempo: effectiveBpm >= 30 && effectiveBpm <= 360 ? tempo(effectiveBpm) : "",
  };
}

export type KeyMode = 0 | 1 | 2;
export function followMasterKey(key: string, mode: KeyMode = 0) {
  if (!key) return "";
  const pair = keyPairs.find((pair) => pair.split("/").includes(key));
  return pair ? (mode === 0 ? pair : pair.split("/")[mode - 1]) : "";
}
