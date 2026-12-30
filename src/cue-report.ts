// The report carries a single comparison, with no reusable track identity.
// Times are milliseconds. A missing position is -1, never the start of a file.
import type { Marks, PhraseMarker, PhraseOverride, Song } from "./api";
import type { Put } from "./marker-edits";
import type { MarkerDraft } from "./anatomy-edits";
import { cues } from "./markers.ts";

const actions = [
  "grid",
  "selecta",
  "restore",
  "align",
  "original",
  "cues",
  "phrases",
  "undo",
] as const;
const phraseKinds = [
  "intro",
  "build",
  "hype",
  "drop",
  "break",
  "outro",
  "phrase",
];
type Action = (typeof actions)[number];
const ms = (frame?: number | null) =>
  frame == null ? -1 : Math.round(frame / 48);
const grid = (m?: Pick<Marks, "bpm" | "grid"> | null) =>
  m ? [Math.round(m.bpm * 1000), ms(m.grid)] : [-1, -1];

function importedGrid(song: Song, before: Marks) {
  const first = song.source?.tempos?.[0];
  const origin = song.meta?.SelectaGridSource;
  const rb =
    song.source?.cue_grid ||
    song.source?.cues?.some((c) => c.key.startsWith("rb-cue-")) ||
    origin === "rekordbox" ||
    origin === "provider" ||
    origin === "rebased";
  if (!rb) return;
  const bpm = Number(first?.Bpm);
  const at = Number(first?.Inizio);
  if (bpm >= 30 && bpm <= 360 && at >= 0 && Number.isFinite(at)) {
    const step = 2880000 / bpm;
    const preceding = Math.max(
      0,
      Math.min(3, (Number(first?.Battito) || 1) - 1),
    );
    const downbeat = Math.round(at * 48000) - preceding * step;
    return {
      bpm,
      grid: Math.round(downbeat < 0 ? downbeat + 4 * step : downbeat),
    };
  }
  if (song.mine?.source_grid?.has_grid) return song.mine.source_grid;
  if (origin === "rekordbox" && !song.mine?.manual) return before;
}

const labels = (phrases: PhraseMarker[] = []) =>
  phrases
    .filter((p) => p.origin === "detected")
    .slice(0, 32)
    .map((p) => [phraseKinds.indexOf(p.kind), ms(p.at), ms(p.bass_at)]);
const corrections = (edits: PhraseOverride[] = []) =>
  edits
    .slice(0, 32)
    .map(({ original, replacement }) => [
      phraseKinds.indexOf(original?.kind ?? ""),
      ms(original?.at),
      phraseKinds.indexOf(replacement?.kind ?? ""),
      ms(replacement?.at),
      ms(replacement?.bass_at),
    ]);

type Time = { at?: number; end?: number | null; hidden?: boolean };
function positions(
  song: Song,
  key: string,
  kind: number,
  was?: Time | null,
  now?: Time | null,
) {
  const linked = song.linked_cues;
  const source = song.source?.cues.find(
    (c) => c.key === key && key.startsWith("rb-cue-"),
  );
  const original = linked?.original[key];
  const projected = linked?.suggested?.[key];
  const times = (p?: Time | null) =>
    !p || p.hidden ? [-1, -1] : [ms(p.at), ms(p.end)];
  return [
    kind,
    ...(original ? original.map(ms) : times(source)),
    ...(projected ? projected.map(ms) : [-1, -1]),
    ...times(was),
    ...times(now),
  ];
}

function visible(song: Song) {
  return cues(song)
    .filter((c) => c.memory || c.slot != null || c.end != null)
    .map((c) => ({ ...c, at: c.sourceAt ?? c.at }));
}
function aligned(song: Song, saved: Song) {
  const after = new Map(visible(saved).map((c) => [c.key, c]));
  // Changed cues get the limited space first. Include unchanged references
  // so a decision to keep the imported positions is visible too.
  return visible(song)
    .map((c) =>
      positions(
        song,
        c.key,
        c.end != null ? 2 : c.slot != null ? 1 : 0,
        c,
        after.get(c.key),
      ),
    )
    .sort((a, b) => Number(moved(b)) - Number(moved(a)))
    .slice(0, 32);
}
function moved(row: number[]) {
  return row[5] !== row[7] || row[6] !== row[8];
}

type Context = {
  kind: Action;
  after: Marks;
  points: number[][];
  overrides?: PhraseOverride[];
  reference?: number | null;
  primary?: number | null;
};
function report(song: Song, before: Marks, change: Context) {
  if (
    song.privateList ||
    song.privateTrack ||
    song.inheritedLock ||
    song.away != null ||
    song.remote ||
    song.friendPlay ||
    song.supplier ||
    song.room_row ||
    "roomGrid" in song ||
    song.unavailable ||
    song.phraseReadOnly
  )
    return;
  const after = change.after;
  const original = importedGrid(song, before);
  return {
    edit_kind: change.kind,
    selecta_grid: grid(song.analysis),
    rekordbox_grid: grid(original),
    prior_grid: grid(before),
    saved_grid: grid(after),
    cue_drop: [
      ms(before.cue),
      ms(after.cue),
      ms(before.drop || null),
      ms(after.drop || null),
    ],
    cue_positions: change.points,
    detected_phrases: labels(song.analysis?.phrases),
    prior_phrases: corrections(song.mine?.phrases),
    saved_phrases: corrections(change.overrides ?? song.mine?.phrases),
    phrase_pins: [
      ms(song.mine?.primary_drop),
      ms(
        change.primary === undefined ? song.mine?.primary_drop : change.primary,
      ),
      ms(song.mine?.phrase_anchor),
      ms(
        change.reference === undefined
          ? song.mine?.phrase_anchor
          : change.reference,
      ),
    ],
  };
}

export type CueReport = NonNullable<ReturnType<typeof report>>;
export function gridReport(
  song: Song,
  before: Marks,
  after: Marks,
  mode: {
    usingDraft: boolean;
    restoring: boolean;
    align: boolean;
    adjusted?: { song: Song };
  },
  snapped?: {
    phrases: PhraseOverride[];
    primary_drop: number | null;
    phrase_anchor: number | null;
  },
) {
  if (
    !mode.adjusted &&
    !snapped &&
    before.cue === after.cue &&
    before.drop === after.drop &&
    before.grid === after.grid &&
    before.bpm === after.bpm
  )
    return;
  const kind = mode.usingDraft
    ? "selecta"
    : mode.restoring
      ? "restore"
      : mode.adjusted
        ? mode.align
          ? "align"
          : "original"
        : "grid";
  return report(song, before, {
    kind,
    after,
    points: aligned(song, mode.adjusted?.song ?? song),
    overrides: snapped?.phrases,
    reference: snapped?.phrase_anchor,
    primary: snapped?.primary_drop,
  });
}

export function markerReport(
  song: Song,
  before: Marks,
  saved: Put[] | MarkerDraft,
  undo: boolean,
) {
  if (!Array.isArray(saved))
    return report(song, before, {
      kind: undo ? "undo" : "phrases",
      after: before,
      points: [],
      overrides: saved.edits,
      reference: saved.anchor,
      primary: saved.primary,
    });
  const points = saved
    .flatMap(({ key, was, now }) => {
      const place = now ?? was;
      if (!place || (!place.memory && place.pad == null && place.end == null))
        return [];
      const row = positions(
        song,
        key,
        place.end != null ? 2 : place.pad != null ? 1 : 0,
        was,
        now,
      );
      return moved(row) ? [row] : [];
    })
    .slice(0, 32);
  if (points.length)
    return report(song, before, {
      kind: undo ? "undo" : "cues",
      after: before,
      points,
    });
}

// The same closed schema is enforced again at the native delivery boundary.
const TIME = 86400000;
function row(value: unknown, limits: number[]) {
  return (
    Array.isArray(value) &&
    value.length === limits.length &&
    limits.every(
      (max, i) =>
        Number.isInteger(value[i]) && value[i] >= -1 && value[i] <= max,
    )
  );
}
function rows(value: unknown, limits: number[]) {
  return (
    Array.isArray(value) &&
    value.length <= 32 &&
    value.every((v) => row(v, limits))
  );
}
export function validCueReport(v: CueReport) {
  const phrase = [6, TIME, 6, TIME, TIME];
  const pins = [TIME, TIME, TIME, TIME];
  return (
    Object.keys(v).length === 11 &&
    actions.includes(v.edit_kind) &&
    [v.selecta_grid, v.rekordbox_grid, v.prior_grid, v.saved_grid].every(
      (item) => row(item, [360000, TIME]),
    ) &&
    row(v.cue_drop, pins) &&
    row(v.phrase_pins, pins) &&
    rows(v.cue_positions, [2, ...pins, ...pins]) &&
    rows(v.detected_phrases, [6, TIME, TIME]) &&
    rows(v.prior_phrases, phrase) &&
    rows(v.saved_phrases, phrase)
  );
}
