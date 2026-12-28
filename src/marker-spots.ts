import type { PhraseMarker, SamplePad } from "./api";
import type { Marker } from "./markers";

export const filters = ["All", "Cues", "Notes", "Phrases"] as const;
export type MarkerFilter = (typeof filters)[number];
export const isPlace = (m: Marker) => m.slot == null && !m.memory;
type Cut = SamplePad & { marker?: string };
export type PhraseLine = { phrase: PhraseMarker; bass: boolean };
export type MarkerSpot = {
  time: string;
  at: number;
  cues: Marker[];
  phrases: PhraseLine[];
  pads: Cut[];
};

function visible(marker: Marker, filter: MarkerFilter) {
  switch (filter) {
    case "All":
      return true;
    case "Cues":
      return !isPlace(marker);
    case "Notes":
      return isPlace(marker) || !!marker.note;
    case "Phrases":
      return false;
  }
}

// Share one time and audition control when positions display identically.
// Each editor still receives its own unrounded frame and original key.
export function markerSpots(
  cues: Marker[],
  phrases: PhraseMarker[],
  pads: Cut[],
  filter: MarkerFilter,
  display: (frame: number) => string,
) {
  const spots = new Map<string, MarkerSpot>();
  function spot(at: number) {
    const time = display(at);
    let row = spots.get(time);
    if (!row) {
      row = { time, at, cues: [], phrases: [], pads: [] };
      spots.set(time, row);
    }
    return row;
  }
  if (filter === "All" || filter === "Phrases") {
    for (const phrase of phrases) {
      spot(phrase.at).phrases.push({ phrase, bass: false });
      if (phrase.bass_at != null)
        spot(phrase.bass_at).phrases.push({ phrase, bass: true });
    }
  }
  for (const marker of cues) {
    if (visible(marker, filter)) spot(marker.at).cues.push(marker);
  }
  if (filter === "All")
    for (const pad of pads) spot(pad.cut.start).pads.push(pad);
  return [...spots.values()].sort((a, b) => a.at - b.at);
}
