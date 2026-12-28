import { linkedCues } from "./linked-cues.ts";
import type { Deck, Marks, Song } from "./api";
import { compareGrids } from "./editor-time.ts";
import { gridOrigin } from "./room-cues.ts";

type Timing = Pick<Marks, "grid" | "bpm">;
/** What a DJ refuses: this measured grid, whatever becomes of their own. */
export const gridKey = ({ grid, bpm }: Timing) => grid + "/" + bpm;

export function gridReview(song: Song, marks: Timing, hz: number) {
  const draft = song.analysis;
  if (!draft || song.remote || "roomGrid" in song) return;
  // Legacy manual edits protected every field before individual pins existed.
  const pins = song.mine?.pinned;
  if (song.mine?.manual && !pins?.length) return;
  const origin = gridOrigin(song);
  const imported =
    origin && ["rekordbox", "provider", "rebased", "linked"].includes(origin);
  // Integer tags can truncate a half beat (87 for a 175 BPM track).
  const multiple =
    Math.abs(
      Math.min(marks.bpm, draft.bpm) * 2 - Math.max(marks.bpm, draft.bpm),
    ) <= 1;
  if (
    !imported &&
    !(multiple && song.tagged && !origin && !pins?.includes("bpm"))
  )
    return;
  const comparison = compareGrids(marks, draft, hz);
  if (!comparison) return;
  if (multiple) {
    comparison.label = marks.bpm + " → " + draft.bpm + " BPM";
    comparison.detail =
      (draft.bpm > marks.bpm ? "Double" : "Half") +
      " time · " +
      comparison.label;
  } else if (
    origin === "rekordbox" &&
    comparison.unit === "ms" &&
    comparison.value < 0 &&
    comparison.value === draft.mp3_grid_shift_ms
  ) {
    comparison.detail += " · Possible MP3 encoder delay";
    comparison.label =
      "MP3 beats " + Math.abs(comparison.value) + " ms earlier";
  }
  return {
    ...comparison,
    source: origin ? undefined : "File BPM tag",
    key: gridKey(draft),
  };
}
type Review = { key: string };
export function reviewStore(storage?: Pick<Storage, "getItem" | "setItem">) {
  const key = "selecta.gridReviews.v1";
  const listeners = new Set<() => void>();
  let rows = new Map<string, string>();
  try {
    storage ??= window.localStorage;
    const saved = JSON.parse(storage.getItem(key) ?? "[]");
    if (Array.isArray(saved))
      rows = new Map(
        saved
          .filter(
            (r) =>
              Array.isArray(r) &&
              typeof r[0] === "string" &&
              typeof r[1] === "string",
          )
          // 0.8.0 also kept the DJ's own grid, and two phrase offsets.
          .map(([id, key]) => [
            id,
            key.replace(/^(\?*).*:(.*)\/\d\/\d$/, "$1$2"),
          ]),
      );
  } catch {
    /* In-memory decisions still work without storage. */
  }
  let revision = 0;
  function change(id: string, value?: string) {
    if (rows.get(id) === value) return;
    if (value) rows.set(id, value);
    else rows.delete(id);
    try {
      storage?.setItem(key, JSON.stringify([...rows]));
    } catch {
      /* Session only. */
    }
    revision++;
    listeners.forEach((fn) => fn());
  }
  return {
    subscribe(fn: () => void) {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    snapshot: () => revision,
    pending: (id: string) => rows.get(id)?.startsWith("?") ?? false,
    deferred: (id: string, r: Review) => rows.get(id) === "??" + r.key,
    defer: (id: string, r: Review) => change(id, "??" + r.key),
    kept: (id: string, r: Review) => rows.get(id) === r.key,
    record(id: string, r: Review) {
      if ([r.key, "?" + r.key, "??" + r.key].includes(rows.get(id) ?? ""))
        return false;
      change(id, "?" + r.key);
      return true;
    },
    keep: (id: string, r: Review) => change(id, r.key),
    // A refusal stays.
    clear(id: string) {
      if (rows.get(id)?.startsWith("?")) change(id);
    },
  };
}
export const reviews = reviewStore();

export function suggestedMarks(
  current: Marks,
  draft: NonNullable<Song["analysis"]>,
): Marks {
  return { ...current, grid: draft.grid, bpm: draft.bpm };
}
/** Only a cross-checked beat measurement can replace imported timing.
 * A live performance or recalled deck must never be re-gridded as a side
 * effect of its waveform finishing in the background. */
export function automaticGrid(
  file: Song,
  d: Deck,
  hz: number,
  store = reviews,
) {
  const draft = file.analysis;
  const m = d.marks;
  if (
    !draft?.recommended ||
    file.id !== d.id ||
    file.unavailable ||
    !d.length ||
    d.starts ||
    d.playing ||
    d.holding ||
    d.offered ||
    d.jog?.touch ||
    d.jog?.frames ||
    d.loop_out > d.loop_in ||
    (!d.has_grid && !file.onGrid && !file.tagged) ||
    (["bpm", "grid", "cue", "drop"] as const).some(
      (k) => file.marks[k] !== m[k],
    )
  )
    return;
  const comparison = gridReview(file, m, hz);
  if (!comparison || store.kept(file.id, comparison)) return;
  const target = suggestedMarks(m, draft);
  const aligned = linkedCues(file, target, "suggested");
  return {
    from: m,
    marks: aligned?.marks ?? target,
    automatic: true,
    selectaGrid: true,
    gridSet: true,
    ...(aligned && { alignLinked: true }),
  };
}
