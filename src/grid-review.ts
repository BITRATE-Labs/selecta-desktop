import type { Marks, Song } from "./api";
import { compareGrids } from "./editor-time.ts";
import { gridOrigin } from "./room-cues.ts";

type Timing = Pick<Marks, "grid" | "bpm" | "bar_offset" | "phrase_offset">;
export function gridReview(song: Song, marks: Timing, hz: number) {
  const draft = song.analysis;
  if (!draft || song.remote || "roomGrid" in song) return;
  // Legacy manual edits protected every field before individual pins existed.
  const pins = song.mine?.pinned;
  if ((song.mine?.manual && !pins?.length) || pins?.includes("phrases")) return;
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
  // Imported beat grids don't establish phrase groupings. The editor
  // can still compare inferred groups without interrupting a load.
  const comparison = compareGrids(marks, draft, hz, false);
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
  const stamp = (m: Timing) =>
    [m.grid, m.bpm, m.bar_offset ?? 0, m.phrase_offset ?? 0].join("/");
  return {
    ...comparison,
    source: origin ? undefined : "File BPM tag",
    key: [origin ?? "tag", stamp(marks), stamp(draft)].join(":"),
  };
}
type Review = NonNullable<ReturnType<typeof gridReview>>;
export function reviewStore(storage?: Pick<Storage, "getItem" | "setItem">) {
  const key = "selecta.gridReviews.v1";
  const listeners = new Set<() => void>();
  let rows = new Map<string, string>();
  try {
    storage ??= window.localStorage;
    const saved = JSON.parse(storage.getItem(key) ?? "[]");
    if (Array.isArray(saved))
      rows = new Map(
        saved.filter(
          (r) =>
            Array.isArray(r) &&
            typeof r[0] === "string" &&
            typeof r[1] === "string",
        ),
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
    clear: (id: string) => change(id),
  };
}
export const reviews = reviewStore();

export function suggestedMarks(
  current: Marks,
  draft: NonNullable<Song["analysis"]>,
): Marks {
  const { grid, bpm, bar_offset, phrase_offset } = draft;
  return { ...current, grid, bpm, bar_offset, phrase_offset };
}
export const gridChoices = ["accept", "compare", "later", "keep"] as const;
export type GridChoice = (typeof gridChoices)[number];

// FLX browse turns are global. Presses carry a deck number. Keep selection
// synchronous because a turn and a press may arrive in one MIDI snapshot.
export function gridSelector() {
  type Notice = {
    id: string;
    visible: () => boolean;
    choose: (choice: GridChoice) => void;
    highlight: (choice: GridChoice) => void;
    index: number;
  };
  const notices = new Map<number, Notice>();
  const reset = (notice: Notice) => {
    notice.index = 0;
    notice.highlight(gridChoices[0]);
  };
  return {
    register(
      side: number,
      id: string,
      visible: Notice["visible"],
      choose: Notice["choose"],
      highlight: Notice["highlight"] = () => {},
    ) {
      const notice = { id, visible, choose, highlight, index: 0 };
      for (const prior of notices.values()) reset(prior);
      notices.set(side, notice);
      reset(notice);
      return () => {
        if (notices.get(side) === notice) notices.delete(side);
      };
    },
    turn(delta: number) {
      const notice = Array.from(notices.values()).findLast((n) => n.visible());
      if (!notice) return false;
      notice.index = Math.max(
        0,
        Math.min(gridChoices.length - 1, notice.index + Math.trunc(delta)),
      );
      notice.highlight(gridChoices[notice.index]);
      return true;
    },
    press(side: number, id: string) {
      const notice = notices.get(side);
      if (!notice?.visible()) return false;
      const choice = gridChoices[notice.index];
      reset(notice);
      // The next snapshot can already describe a different track. Swallow
      // the press rather than deciding for it or starting a library load.
      if (notice.id === id) notice.choose(choice);
      return true;
    },
  };
}
export const gridBrowse = gridSelector();
