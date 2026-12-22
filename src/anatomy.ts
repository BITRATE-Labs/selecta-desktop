import type { Deck, Song } from "./api";
import { editsFor } from "./anatomy-edits.ts";
import { landmarks } from "./smart-snap.ts";

export type Phrase = {
  at: number;
  kind: "drop" | "phrase" | "build" | "break" | "intro" | "outro" | "hype";
  bass?: number;
  inferred: boolean;
};

const full = 64;
const slack = 4;

// Work in source frames. The deck's accepted grid is the only grid shared
// by the suggestions, the waveform and the live alignment command.
export function anatomy(
  song: Song | undefined,
  deck: Pick<Deck, "id" | "marks" | "length" | "has_grid">,
  hz: number,
): Phrase[] {
  const { bpm, grid, bar_offset = 0, phrase_offset = 0, drop } = deck.marks;
  const beat = (hz * 60) / bpm;
  if (
    deck.has_grid === false ||
    song?.has_grid === false ||
    !Number.isFinite(beat) ||
    beat < 1 ||
    !Number.isFinite(grid) ||
    !Number.isFinite(deck.length) ||
    deck.length <= 0
  )
    return [];

  const points = new Map<number, Phrase>();
  const valid = (at: number) =>
    Number.isFinite(at) && at >= 0 && at < deck.length;
  const put = (at: number, kind: Phrase["kind"], bass?: number) => {
    if (!valid(at)) return;
    const p: Phrase = { at, kind, inferred: false };
    if (kind === "drop" && bass != null && valid(bass) && bass > at)
      p.bass = bass;
    points.set(at, p);
  };
  // An imported drop and its manually adjusted version can land a few
  // frames apart. Keep the DJ's position and the detected bass entrance.
  const refine = (at: number, kind: Phrase["kind"]) => {
    if (!valid(at)) return;
    let bass: number | undefined;
    for (const p of points.values()) {
      if (Math.abs(p.at - at) > beat) continue;
      bass ??= p.bass;
      points.delete(p.at);
    }
    put(at, kind, bass);
  };
  for (const cue of song?.suggestions ?? [])
    put(cue.at, cue.kind === "change" ? "phrase" : cue.kind, cue.bass_at);
  if (drop > 0) refine(drop, "drop");

  // Reuse Smart Snap's visibility and pad overrides. A note mentioning
  // a drop in passing must not turn a memory cue into a structural edit.
  if (song?.source || song?.mine) {
    let previous: Phrase | undefined;
    for (const p of landmarks(deck, song, true)) {
      const label = p.label?.match(
        /^(drop|intro|build|hype|break|outro|phrase|bass)(?:\s*\d+)?$/,
      )?.[1];
      if (label === "bass") {
        if (previous?.kind === "drop" && p.at - previous.at <= 32 * beat)
          previous.bass = p.at;
      } else if (label) {
        refine(p.at, label as Phrase["kind"]);
      }
      previous = points.get(p.at) ?? previous;
    }
  }

  const edits = editsFor(song?.id || deck.id);
  const removed = edits.filter((p) => p.kind === "remove");
  for (const at of points.keys())
    if (edits.some((p) => Math.abs(at - p.at) <= beat)) points.delete(at);
  for (const edit of edits)
    if (edit.kind !== "remove") put(edit.at, edit.kind, edit.bass);

  const rows: Phrase[] = [];
  const step = full * beat;
  const origin = grid + (4 * bar_offset + 16 * phrase_offset) * beat;
  // Grid and observed frames are independently rounded to integer samples.
  // Keep a prediction just before zero when it rounds onto the first frame.
  let next = origin - Math.floor((origin + 0.5) / step) * step;
  // Every observed boundary starts a fresh count. Stop one bar short so
  // e.g. a change at beat 188 replaces the predicted boundary at 192.
  function fill(end: number) {
    for (; next < end; next += step) {
      const at = Math.max(0, Math.round(next));
      if (valid(at) && !removed.some((p) => Math.abs(at - p.at) <= beat))
        rows.push({ at, kind: "phrase", inferred: true });
    }
  }
  for (const p of [...points.values()].sort((a, b) => a.at - b.at)) {
    fill(p.at - slack * beat - 1);
    const last = rows.at(-1);
    if (
      p.kind === "drop" &&
      last?.kind === "phrase" &&
      Math.abs((p.at - last.at) / beat - 32) <= slack &&
      !edits.some((e) => e.at === last.at)
    ) {
      last.kind = "hype";
      last.inferred = true;
    }
    rows.push(p);
    next = p.at + step;
  }
  fill(deck.length);
  return rows;
}

// Count complete phrases, carrying any shorter lead-in along with them.
// A cut that starts halfway through a build may have no full phrase.
export function phraseStart(
  rows: Phrase[],
  dropAt: number,
  count: number,
  beat: number,
): number | undefined {
  if (!(beat > 0) || !Number.isInteger(count) || count < 0) return;
  if (!count) return dropAt;
  let end = dropAt;
  for (let i = rows.length - 1; i >= 0; i--) {
    const p = rows[i];
    if (p.at >= end) continue;
    if (
      p.kind !== "hype" &&
      end - p.at >= (full - slack) * beat - 1 &&
      --count === 0
    )
      return p.at;
    end = p.at;
  }
}
