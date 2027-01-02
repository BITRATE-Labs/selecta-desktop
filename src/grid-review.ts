import { linkedCues } from "./linked-cues.ts";
import {
  browserTracks,
  localStorage,
  watchTrackStorage,
} from "./window-storage.ts";
import type { Deck, Marks, Song } from "./api";
import { compareGrids } from "./editor-time.ts";
import { gridOrigin } from "./room-cues.ts";

type Timing = Pick<Marks, "grid" | "bpm">;
/** What a DJ refuses: this measured grid, whatever becomes of their own. */
export const gridKey = ({ grid, bpm }: Timing) => grid + "/" + bpm;

// Tiny tempo differences can still accumulate into audible drift. Compare
// the same downbeat at both ends of a straight grid, including late anchors.
function aligned(current: Timing, next: Timing, hz: number, frames: number) {
  const step = (hz * 60) / next.bpm;
  const rate = current.bpm / next.bpm;
  const delta = next.grid - current.grid * rate;
  const bar = 4 * step;
  const start = delta - bar * Math.round(delta / bar);
  const end = start + frames * (rate - 1);
  return Math.max(Math.abs(start), Math.abs(end)) <= hz * 0.02;
}

function reviewSource(song: Song, multiple: boolean) {
  // Legacy manual edits protected every field before individual pins existed.
  const pins = song.mine?.pinned;
  if (song.mine?.manual && !pins?.length) return;
  const origin = gridOrigin(song);
  if (origin && ["rekordbox", "provider", "rebased", "linked"].includes(origin))
    return origin;
  if (multiple && song.tagged && !origin && !pins?.includes("bpm"))
    return "tag";
}

export function gridReview(
  song: Song,
  marks: Timing,
  hz: number,
  frames?: number,
) {
  const draft = song.analysis;
  if (!draft || song.remote || "roomGrid" in song) return;
  // Integer tags can truncate a half beat (87 for a 175 BPM track).
  const multiple =
    Math.abs(
      Math.min(marks.bpm, draft.bpm) * 2 - Math.max(marks.bpm, draft.bpm),
    ) <= 1;
  const origin = reviewSource(song, multiple);
  if (!origin) return;
  const comparison = compareGrids(marks, draft, hz);
  if (!comparison) return;
  // Keep the exact numbers available for a deliberate comparison in Grid.
  if (
    !multiple &&
    comparison.unit === "BPM" &&
    frames &&
    frames > 0 &&
    aligned(marks, draft, hz, frames)
  )
    return;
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
    source: origin === "tag" ? "File BPM tag" : undefined,
    key: gridKey(draft),
  };
}
type Review = { key: string };
const key = "selecta.gridReviews.v1";
function readReviews(raw: string) {
  const saved: unknown = JSON.parse(raw);
  const rows = new Map<string, string>();
  if (Array.isArray(saved)) {
    for (const row of saved) {
      if (!Array.isArray(row)) continue;
      const [id, choice] = row;
      // 0.8.0 also kept the DJ's own grid and two phrase offsets.
      if (typeof id === "string" && typeof choice === "string")
        rows.set(id, choice.replace(/^(\?*).*:(.*)\/\d\/\d$/, "$1$2"));
    }
  }
  return rows;
}
export function reviewStore(
  storage: Pick<Storage, "getItem" | "setItem"> = localStorage,
) {
  const listeners = new Set<() => void>();
  let rows = new Map<string, string>();
  let saved: string | undefined;
  let revision = 0;
  function publish() {
    revision++;
    listeners.forEach((fn) => fn());
  }
  function read() {
    try {
      const raw = storage.getItem(key) ?? "[]";
      if (raw === saved) return false;
      rows = readReviews(raw);
      saved = raw;
      return true;
    } catch {
      return false;
    }
  }
  read();
  // Another tab can write before its storage event reaches this desk.
  function refresh() {
    if (browserTracks && read()) publish();
  }
  function change(id: string, value?: string) {
    if (rows.get(id) === value) return;
    if (value) rows.set(id, value);
    else rows.delete(id);
    try {
      const raw = JSON.stringify([...rows]);
      storage.setItem(key, raw);
      saved = raw;
    } catch {
      /* Session only. */
    }
    publish();
  }
  return {
    subscribe(fn: () => void) {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    snapshot: () => revision,
    refresh,
    pending: (id: string) => rows.get(id)?.startsWith("?") ?? false,
    kept: (id: string, r: Review) => rows.get(id) === r.key,
    record(id: string, r: Review) {
      refresh();
      if ([r.key, "?" + r.key, "??" + r.key].includes(rows.get(id) ?? ""))
        return false;
      change(id, "?" + r.key);
      return true;
    },
    keep(id: string, r: Review) {
      refresh();
      change(id, r.key);
    },
    // A refusal stays.
    clear(id: string) {
      refresh();
      if (rows.get(id)?.startsWith("?")) change(id);
    },
  };
}
export const reviews = reviewStore();
watchTrackStorage(key, reviews.refresh);

export function suggestedMarks(
  current: Marks,
  draft: NonNullable<Song["analysis"]>,
): Marks {
  return { ...current, grid: draft.grid, bpm: draft.bpm };
}
function inUse(d: Deck) {
  return !!(
    !d.length ||
    d.starts ||
    d.playing ||
    d.holding ||
    d.offered ||
    d.jog?.touch ||
    d.jog?.frames ||
    d.loop_out > d.loop_in
  );
}

function matchesOriginal(file: Song, d: Deck) {
  if (!d.has_grid && !file.onGrid && !file.tagged) return false;
  // The deck's Cue can be a called memory cue.
  return (["bpm", "grid", "drop"] as const).every(
    (k) => file.marks[k] === d.marks[k],
  );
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
  const m = { ...d.marks, cue: file.marks.cue };
  if (
    !draft?.recommended ||
    file.id !== d.id ||
    file.unavailable ||
    inUse(d) ||
    !matchesOriginal(file, d)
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
