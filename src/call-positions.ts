import type { Deck, DeckSettings, Song } from "./api";
import { cues, markers } from "./markers.ts";
import { sections } from "./anatomy.ts";

export const phraseBeats = 64;

// Both the whole-track guide and the scrolling painter sample these same
// stops. Only send positions to the painter, never the song or cue text.
export type CallStops = {
  markers: number[];
  offset: number;
  length: number;
};

export type DetailCalls = {
  stops: CallStops;
  hideBack: boolean;
  hideNext: boolean;
};

export function phraseCall(d: Deck, prefs: DeckSettings) {
  return !!(
    prefs.phrase_call &&
    d.playing &&
    d.has_grid !== false &&
    d.marks.bpm > 0
  );
}

// Match catalog::adjacent. Only the moving head is sampled during a frame.
// Rebuild the ordered list when this load, its markers or the stop settings change.
export function callPositions(
  d: Deck,
  song: Song | undefined,
  prefs: DeckSettings,
  hz: number,
): CallStops {
  const beat = (60 * hz) / d.marks.bpm;
  if (phraseCall(d, prefs))
    return { markers: [], offset: beat * phraseBeats, length: d.length };
  const stops = new Set<number>();
  const add = (at: number) => {
    if (at >= 0 && at < d.length) stops.add(at);
  };
  if (prefs.stop_memory !== false) {
    // The deck's Cue can be a called memory cue. The saved one stays a stop.
    for (const [key, at] of [
      ["cue", song?.marks?.cue],
      ["cue", d.marks.cue],
      ["drop", d.marks.drop],
    ] as const) {
      if (at == null || (key === "drop" && !at)) continue;
      const edits = song?.mine?.pinned;
      const pinned = edits?.includes("grid") && !edits.includes(key);
      add(
        (pinned ? song?.source?.memoryBeats?.get(Math.round(at)) : undefined) ??
          at,
      );
    }
  }
  for (const c of cues(song)) {
    const memory = c.end != null ? prefs.stop_loops : prefs.stop_memory;
    if (
      (c.memory && memory !== false) ||
      (c.slot != null && prefs.stop_hot !== false)
    )
      add(c.at);
  }
  if (prefs.stop_notes !== false && song?.notes) {
    for (const m of markers(song)) {
      if (
        !m.off &&
        (m.note ||
          (!m.memory && m.slot == null && !song.mine?.hidden?.includes(m.key)))
      )
        add(m.at);
    }
  }
  if (song?.phrases?.length) {
    const starts = new Set(
      sections(song.phrases, d.length, beat).map((s) => s.start),
    );
    if (prefs.stop_sections !== false) starts.forEach(add);
    if (prefs.stop_phrases !== false) {
      for (const row of song.phrases) {
        if (!starts.has(row.at)) add(row.at);
        if (row.bass_at != null && !starts.has(row.bass_at)) add(row.bass_at);
      }
    }
  }
  return {
    markers: [...stops].sort((a, b) => a - b),
    offset: 0,
    length: d.length,
  };
}

export function callAt(stops: CallStops, head: number, forward: boolean) {
  const { markers, offset, length } = stops;
  if (offset) {
    const at = head + (forward ? offset : -offset);
    return at >= 0 && at < length ? at : undefined;
  }
  let left = 0,
    right = markers.length;
  while (left < right) {
    const mid = (left + right) >>> 1;
    if (forward ? markers[mid] <= head + 1 : markers[mid] < head - 1)
      left = mid + 1;
    else right = mid;
  }
  return markers[forward ? left : left - 1];
}
