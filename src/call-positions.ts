import type { Deck, DeckSettings, Song } from "./api";
import { cues, markers } from "./markers.ts";
import { sections } from "./anatomy.ts";

export const phraseBeats = 64;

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
) {
  const beat = (60 * hz) / d.marks.bpm;
  const inside = (n: number) => (n >= 0 && n < d.length ? n : undefined);
  if (phraseCall(d, prefs)) {
    const offset = beat * phraseBeats;
    return (head: number, forward: boolean) =>
      inside(head + (forward ? offset : -offset));
  }
  const stops = new Set<number>();
  const add = (at: number) => {
    if (inside(at) != null) stops.add(at);
  };
  if (prefs.stop_memory !== false) {
    for (const key of ["cue", "drop"] as const) {
      const at = d.marks[key];
      if (key === "drop" && !at) continue;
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
  const ordered = [...stops].sort((a, b) => a - b);
  return (head: number, forward: boolean) => {
    let left = 0,
      right = ordered.length;
    while (left < right) {
      const mid = (left + right) >>> 1;
      if (forward ? ordered[mid] <= head + 1 : ordered[mid] < head - 1)
        left = mid + 1;
      else right = mid;
    }
    return ordered[forward ? left : left - 1];
  };
}
