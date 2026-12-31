import type { PhraseMarker } from "../api";
import { revisePhrase, type MarkerDraft } from "../anatomy-edits.ts";
import { isDrop } from "../drop-timing.ts";
import type { AnalysisFile } from "./audio";
import {
  count,
  frames,
  hz,
  oneOf,
  requireThat,
  seconds,
  type Args,
} from "./input.ts";

// Move a marker as one edit: the old point goes and the new one arrives. A
// section starts at its first named marker, so moving a drop also clears what
// would still start it at the old place.
const unitBeats = { beat: 1, bar: 4, phrase: 64 } as const;
type Unit = keyof typeof unitBeats;
const named = ["intro", "build", "drop", "break", "outro"];
const isNamed = (p: PhraseMarker) => named.includes(p.kind);
// Closer than this a leftover point can't be a phrase line of its own. The
// same 28 beats as anatomy.ts.
const line = 28;

export type MarkerMove = {
  action: "move";
  from: number;
  row: PhraseMarker;
  next: PhraseMarker;
  /** Already at the new point. The moved marker takes its place. */
  taken?: PhraseMarker;
  /** Other markers that would start the section too early or split it. */
  cleared: PhraseMarker[];
  primary: boolean;
  beat: number;
  beats: number;
  title: string;
  evidence: string;
  reviewed: boolean;
};

export const beatOf = ({ deck }: AnalysisFile) => {
  const beat = (60 * hz) / deck.marks.bpm;
  requireThat(
    beat > 0 && Number.isFinite(beat) && deck.has_grid !== false,
    "Set a beatgrid before moving a marker by beats.",
  );
  return beat;
};

/** `by` with a unit, or an exact time. Beats when no unit is given. */
export function destination(
  file: AnalysisFile,
  from: number,
  a: Args,
  time: unknown,
) {
  requireThat(
    (time != null) !== (a.by != null),
    "Choose either a time or a distance.",
  );
  requireThat(a.unit == null || a.by != null, "A unit needs a distance.");
  let wanted: number;
  if (a.by != null) {
    const unit = oneOf(a.unit ?? "beat", Object.keys(unitBeats) as Unit[]);
    const by = count(a.by, -512, 512);
    requireThat(by, "Choose a distance other than zero.");
    wanted = Math.round(from + by * unitBeats[unit] * beatOf(file));
  } else wanted = frames(time);
  requireThat(
    wanted >= 0 && wanted < file.deck.length,
    "That point is outside the track.",
  );
  return wanted;
}

export function primaryOf({ song, deck }: AnalysisFile) {
  const rows = song.phrases ?? [];
  const at = song.primary_drop ?? rows.find(isDrop)?.at ?? deck.marks.drop;
  return at > 0 ? at : undefined;
}

/** The marker already on a point. Recomputing a grid point in seconds can
 * land a sample or two away from it. */
export function markerAt(rows: PhraseMarker[], at: number, beat: number) {
  return rows
    .filter((p) => Math.abs(p.at - at) <= beat / 16)
    .sort((a, b) => Math.abs(a.at - at) - Math.abs(b.at - at))[0];
}

export function sectionStart(rows: PhraseMarker[], row: PhraseMarker) {
  let start = row;
  for (const p of rows.slice(0, rows.indexOf(row)).reverse()) {
    if (p.kind === row.kind && isDrop(p) === isDrop(row)) start = p;
    else if (isNamed(p)) break;
  }
  return start;
}

export const short = (at: number) => (at / hz).toFixed(1) + "s";

function clearedRows(
  rows: PhraseMarker[],
  row: PhraseMarker,
  taken: PhraseMarker | undefined,
  at: number,
) {
  if (!isNamed(row)) return [];
  const start = row.kind === "drop" ? sectionStart(rows, row) : row;
  const [low, high] = [Math.min(start.at, at), Math.max(row.at, at)];
  const between = rows.filter(
    (p) =>
      p !== row && p !== taken && p.at >= low && p.at <= high && isNamed(p),
  );
  const wall = between.find(
    (p) => p.kind !== row.kind && !(row.kind === "drop" && p.kind === "build"),
  );
  requireThat(
    !wall,
    wall &&
      `The ${wall.kind} at ${seconds(wall.at)}s is in between. Move or remove it first.`,
  );
  return between;
}

/** A delayed bass hit keeps its distance. A drop already there keeps its own. */
function bassFor(
  row: PhraseMarker,
  taken: PhraseMarker | undefined,
  at: number,
) {
  const p = taken?.bass_at != null ? taken : row;
  return p.bass_at == null ? undefined : at + p.bass_at - p.at;
}

function target(rows: PhraseMarker[], row: PhraseMarker, to: PhraseMarker) {
  const wanted = to.at;
  requireThat(wanted !== row.at, "The marker is already there.");
  const taken = rows.find((p) => p !== row && p.at === wanted);
  requireThat(
    !taken ||
      !isNamed(taken) ||
      (taken.kind === to.kind && taken.kind === row.kind),
    taken &&
      `A ${taken.kind} already starts at ${seconds(taken.at)}s. Remove it first or choose another point.`,
  );
  return taken;
}

export function moveMarker(
  file: AnalysisFile,
  row: PhraseMarker,
  wanted: number,
  options: { kind?: PhraseMarker["kind"]; primary?: boolean } = {},
): MarkerMove {
  const { song, deck } = file;
  const rows = song.phrases ?? [];
  const beat = (60 * hz) / deck.marks.bpm;
  const others = rows.filter((p) => p !== row);
  const at = markerAt(others, wanted, beat)?.at ?? wanted;
  const next: PhraseMarker = {
    at,
    kind: options.kind ?? row.kind,
    origin: "manual",
  };
  const taken = target(rows, row, next);
  const cleared = clearedRows(rows, row, taken, at);
  if (next.kind === "drop") {
    const bass = bassFor(row, taken, at);
    if (bass != null) next.bass_at = bass;
  }
  const end = next.bass_at ?? at;
  const stay = others.filter((p) => p !== taken && !cleared.includes(p));
  requireThat(
    end < deck.length &&
      !stay.some((p) => p.at <= end && (p.bass_at ?? p.at) >= at),
    "Choose a time clear of other markers and bass hits.",
  );
  const current = primaryOf(file);
  const holds = [row, taken, ...cleared].some(
    (p) => p?.kind === "drop" && p.at === current,
  );
  return {
    action: "move",
    from: row.at,
    row,
    next,
    taken,
    cleared,
    primary: next.kind === "drop" && (options.primary === true || holds),
    beat,
    beats: Math.round(((at - row.at) / beat) * 100) / 100,
    title: `Move ${row.kind} ${short(row.at)} → ${short(at)}`,
    evidence: "",
    reviewed: false,
  };
}

/** What stays where a section marker was: a plain phrase line, unless it
 * would crowd the new start. */
export function leftover(
  move: MarkerMove,
  p: PhraseMarker,
): PhraseMarker | undefined {
  if (!isNamed(p) || Math.abs(p.at - move.next.at) < line * move.beat) return;
  return { at: p.at, kind: "phrase", origin: "manual" };
}

/** A drop from before the first edit has no original to dismiss, so the
 * detected one would come back in its place. */
function known(draft: MarkerDraft, row: PhraseMarker): MarkerDraft {
  if (row.kind !== "drop") return draft;
  return {
    ...draft,
    edits: draft.edits.map((e) =>
      e.replacement?.at === row.at && !e.original
        ? { ...e, original: { at: row.at, kind: "drop" as const } }
        : e,
    ),
  };
}
export const removeRow = (draft: MarkerDraft, row: PhraseMarker) =>
  revisePhrase(known(draft, row), row);

export function moveDraft(draft: MarkerDraft, move: MarkerMove): MarkerDraft {
  const { row, next, taken, cleared, primary } = move;
  let edits = draft;
  for (const p of [row, ...cleared])
    edits = revisePhrase(known(edits, p), p, leftover(move, p));
  edits = revisePhrase(edits, taken, next);
  return {
    edits: edits.edits,
    primary: primary ? next.at : edits.primary,
    // The anchor sets which beat phrases are counted from. It moves along.
    anchor: draft.anchor === row.at ? next.at : edits.anchor,
  };
}
