import type { Deck, Song, PhraseMarker } from "../api";
import { phraseStart } from "../anatomy.ts";
import { revisePhrase, type MarkerDraft } from "../anatomy-edits.ts";
import { isDrop } from "../drop-timing.ts";
import {
  frames,
  hz,
  items,
  numberIn,
  only,
  requireThat,
  oneOf,
  word,
  type Args,
} from "./input.ts";
import {
  beatOf,
  destination,
  markerAt,
  moveDraft,
  moveMarker,
  primaryOf,
  removeRow,
  sectionStart,
  short,
} from "./marker-move.ts";
import type { WindowSpec } from "./turn";

export type AnalysisFile = { song: Song; deck: Deck };
export function beforeDrop({ song, deck }: AnalysisFile, count: number) {
  const { marks, length } = deck;
  const drop =
    song.primary_drop ?? song.phrases?.find(isDrop)?.at ?? marks.drop;
  requireThat(
    drop > 0 && drop < length && marks.bpm > 0 && deck.has_grid !== false,
    "This track needs a beatgrid and a known drop.",
  );
  const beat = (hz * 60) / marks.bpm;
  const at =
    phraseStart(song.phrases ?? [], drop, count, beat) ??
    Math.round(drop - count * 64 * beat);
  requireThat(
    at >= 0 && at < length,
    "This track does not have enough lead-in before its drop.",
  );
  return at;
}

function openPoint(rows: PhraseMarker[], wanted: number, beat: number) {
  const row = markerAt(rows, wanted, beat);
  const at = row?.at ?? wanted;
  requireThat(
    !row || ["drop", "phrase", "hype"].includes(row.kind),
    "A named section already starts there. Ask before changing its type.",
  );
  requireThat(
    !rows.some((p) => p !== row && p.at <= at && (p.bass_at ?? p.at) >= at),
    "That point overlaps another marker or bass hit.",
  );
  return { at, row };
}

function dropMove(file: AnalysisFile, prior: PhraseMarker, wanted: number) {
  const there = Math.abs(prior.at - wanted) <= beatOf(file) / 16;
  if (!there) return moveMarker(file, prior, wanted);
  // Asked for the primary's own place. An earlier drop may still start the
  // section, so that one moves up to it.
  const start = sectionStart(file.song.phrases ?? [], prior);
  return start === prior
    ? { action: "unchanged" as const, at: prior.at }
    : moveMarker(file, start, wanted);
}

// A placement is a DJ edit. Only a listening review can create evidence.
export function placeDrop(file: AnalysisFile, a: Args) {
  only(a, "track action at by unit");
  const action = oneOf(a.action ?? "move", ["move", "add", "primary"]);
  const rows = file.song.phrases ?? [];
  const current = primaryOf(file);
  requireThat(
    a.by == null || current,
    "This track has no drop yet. Give the time in seconds.",
  );
  const wanted = destination(file, current ?? 0, a, a.at);
  const prior = rows.find((p) => p.at === current && p.kind === "drop");
  if (action === "move" && prior) return dropMove(file, prior, wanted);
  const { at, row } = openPoint(rows, wanted, beatOf(file));
  const choice = action === "primary";
  const marked = !!row && isDrop(row);
  requireThat(marked || !choice, "Choose a drop that is already marked.");
  if (marked && at === current) return { action: "unchanged" as const, at };
  const next: PhraseMarker = { ...row, at, kind: "drop", origin: "manual" };
  return {
    action: "place" as const,
    row,
    // Pin the drop that stays, or a new grid could count past it.
    kept: choice ? undefined : prior,
    next,
    only: choice,
    primary: true,
    title: choice
      ? `Make the drop at ${short(at)} primary`
      : `Add a primary drop at ${short(at)}`,
    evidence: prior && !choice ? `Keep the drop at ${short(prior.at)}.` : "",
    reviewed: false,
  };
}

export function windows(id: string, length: number, a: Args) {
  only(a, "track starts duration earlierFindings");
  const duration = Math.round(numberIn(a.duration ?? 10, 1, 12) * hz);
  return items(a.starts, 4).map((start) => {
    const at = frames(start);
    const available = Math.min(duration, length - at);
    requireThat(
      available >= hz,
      "Choose at least one second inside the track.",
    );
    return { id, at, length: available };
  });
}
function covered(point: number, id: string, heard: WindowSpec[], end: number) {
  // A sample at the very edge is inadequate evidence for a change of section.
  return heard.some(
    (c) =>
      c.id === id &&
      c.at <= Math.max(0, point - hz / 2) &&
      c.at + c.length >= Math.min(end, point + hz / 2),
  );
}
const types = [
  "phrase",
  "intro",
  "drop",
  "break",
  "hype",
  "outro",
  "build",
] as const;
function markerRow(rows: PhraseMarker[], action: string, at: number) {
  if (action === "add") return;
  const row = rows.find((r) => Math.abs(r.at - at) <= 3);
  requireThat(row, "Use the exact seconds of an inspected marker.");
  return row;
}
function markerTarget(file: AnalysisFile, a: Args) {
  only(a, "track action at to by unit kind primary evidence basis");
  const action = oneOf(a.action, ["verify", "move", "remove", "add"]);
  const at = frames(a.at);
  const row = markerRow(file.song.phrases ?? [], action, at);
  const kind = a.kind == null ? row?.kind : oneOf(a.kind, types);
  const fixed = action === "verify" || action === "remove";
  requireThat(kind && (!fixed || kind === row?.kind), "Check the marker kind.");
  const from = row?.at ?? at;
  requireThat(from < file.deck.length, "That point is outside the track.");
  if (action === "move")
    return { action, row, kind, from, to: destination(file, from, a, a.to) };
  requireThat(
    [a.to, a.by, a.unit].every((v) => v === undefined),
    "Only moving a marker takes a destination.",
  );
  return { action, row, kind, from, to: from };
}

type Target = ReturnType<typeof markerTarget>;
function checkEvidence(
  { song, deck }: AnalysisFile,
  a: Args,
  heard: WindowSpec[],
  { from, to, action }: Target,
) {
  // A correction the DJ spells out needs no evidence. Never claim any.
  const basis =
    a.basis ?? (action === "verify" || a.evidence ? "audio" : "manual");
  const reviewed = oneOf(basis, ["audio", "manual"]) === "audio";
  requireThat(
    reviewed || action !== "verify",
    "Verification needs audio evidence.",
  );
  if (reviewed)
    requireThat(
      covered(from, song.id, heard, deck.length) &&
        covered(to, song.id, heard, deck.length),
      "Listen across the original and proposed times first.",
    );
  return reviewed;
}
function primaryDrop(
  { song, deck }: AnalysisFile,
  a: Args,
  { kind, action, row, from }: Target,
) {
  requireThat(a.primary == null || typeof a.primary === "boolean");
  const primary =
    a.primary === true ||
    (kind === "drop" &&
      row != null &&
      from === (song.primary_drop ?? deck.marks.drop));
  requireThat(
    !a.primary ||
      (kind === "drop" && action !== "remove" && action !== "verify"),
    "Only a new or moved drop can become primary.",
  );
  return primary;
}
function newPoint({ song, deck }: AnalysisFile, { kind, to }: Target) {
  requireThat(
    to < deck.length &&
      !song.phrases?.some((p) => p.at <= to && (p.bass_at ?? p.at) >= to),
    "Choose a time clear of other markers and bass hits.",
  );
  return { at: to, kind, origin: "manual" as const };
}

export function markerChange(file: AnalysisFile, a: Args, heard: WindowSpec[]) {
  const target = markerTarget(file, a);
  const { action, row, kind, from, to } = target;
  const reviewed = checkEvidence(file, a, heard, target);
  const primary = primaryDrop(file, a, target);
  const evidence = reviewed ? word(a.evidence, 500) : "";
  if (action === "move") {
    const move = moveMarker(file, row!, to, { kind, primary });
    return { ...move, evidence, reviewed };
  }
  const next: PhraseMarker | undefined =
    action === "add" ? newPoint(file, target) : undefined;
  const verb = { remove: "Remove", add: "Add", verify: "Reviewed" }[action];
  return {
    action,
    row,
    next,
    primary: !!next && primary,
    title: `${verb} ${kind} at ${short(from)}`,
    evidence,
    reviewed,
  };
}

export type MarkerEdit =
  | Exclude<ReturnType<typeof placeDrop>, { action: "unchanged" }>
  | ReturnType<typeof markerChange>;
/** The saved decisions after one edit. The desk works out the markers. */
export function applyEdit(draft: MarkerDraft, edit: MarkerEdit): MarkerDraft {
  if (edit.action === "move") return moveDraft(draft, edit);
  const { row, next, primary } = edit;
  if (edit.action === "place") {
    if (edit.only) return { ...draft, primary: edit.next!.at };
    const base = edit.kept ? revisePhrase(draft, edit.kept, edit.kept) : draft;
    return revisePhrase(base, row, next, true);
  }
  return next
    ? revisePhrase(draft, row, next, primary)
    : removeRow(draft, row!);
}
