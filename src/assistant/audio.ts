import type { Deck, Song, PhraseMarker } from "../api";
import { phraseStart } from "../anatomy.ts";
import { isDrop } from "../drop-timing.ts";
import {
  count,
  frames,
  hz,
  items,
  numberIn,
  only,
  requireThat,
  seconds,
  oneOf,
  word,
  type Args,
} from "./input.ts";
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

function dropTarget(deck: Deck, current: number, a: Args) {
  const beat = (60 * hz) / deck.marks.bpm;
  requireThat(
    beat > 0 && Number.isFinite(beat) && deck.has_grid !== false,
    "Set a beatgrid before editing the drop.",
  );
  const offset =
    a.offsetPhrases == null ? undefined : count(a.offsetPhrases, -8, 8);
  if (offset != null)
    requireThat(
      offset && current > 0 && current < deck.length,
      "Choose a nonzero phrase offset from a known drop.",
    );
  const wanted =
    offset == null ? frames(a.at) : Math.round(current + offset * 64 * beat);
  requireThat(
    wanted >= 0 && wanted < deck.length,
    "That drop would be outside the track.",
  );
  return { wanted, beat };
}

function dropSlot(rows: PhraseMarker[], wanted: number, beat: number) {
  // Bind to the existing frame. Recomputing a grid point in seconds can put
  // two different markers a sample apart, or on top of a bass delay.
  const row = rows
    .filter((p) => Math.abs(p.at - wanted) <= beat / 16)
    .sort((a, b) => Math.abs(a.at - wanted) - Math.abs(b.at - wanted))[0];
  const at = row?.at ?? wanted;
  requireThat(
    !row || row.kind === "drop" || row.kind === "phrase",
    "A named section already starts there. Ask before changing its type.",
  );
  requireThat(
    !rows.some((p) => p !== row && p.at <= at && (p.bass_at ?? p.at) >= at),
    "That point overlaps another marker or bass hit.",
  );
  return { at, row };
}

// A placement is a DJ edit. Only a listening review can create evidence.
export function placeDrop({ song, deck }: AnalysisFile, a: Args) {
  only(a, "track at offsetPhrases keepOriginal");
  requireThat(
    (a.at != null) !== (a.offsetPhrases != null),
    "Choose either a time or a phrase offset.",
  );
  requireThat(a.keepOriginal == null || typeof a.keepOriginal === "boolean");
  const rows = song.phrases ?? [];
  const current = song.primary_drop ?? rows.find(isDrop)?.at ?? deck.marks.drop;
  const { wanted, beat } = dropTarget(deck, current, a);
  const { at, row } = dropSlot(rows, wanted, beat);
  const prior = rows.find((p) => p.at === current && p.kind === "drop");
  const next: PhraseMarker = { ...row, at, kind: "drop", origin: "manual" };
  const keep = a.keepOriginal !== false;
  const from = current > 0 && current !== at ? current : undefined;
  const title = "Set primary drop at " + seconds(at) + "s";
  return {
    action: "set_drop",
    row,
    next,
    primary: true,
    prior,
    keep,
    from,
    title,
    evidence:
      from == null
        ? ""
        : (keep ? "Keep" : "Remove") + " the drop at " + seconds(from) + "s.",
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
function markerTarget({ song, deck }: AnalysisFile, a: Args) {
  only(a, "track action at to kind primary evidence basis");
  const action = oneOf(a.action, ["verify", "move", "remove", "add"]);
  const rows = song.phrases ?? [];
  const at = frames(a.at);
  const row =
    action === "add" ? undefined : rows.find((r) => Math.abs(r.at - at) <= 3);
  requireThat(
    action === "add" || row,
    "Use the exact seconds of an inspected marker.",
  );
  const kind = a.kind == null ? row?.kind : oneOf(a.kind, types);
  requireThat(
    kind &&
      ((action !== "verify" && action !== "remove") || kind === row?.kind),
    "Check the marker kind.",
  );
  const from = row?.at ?? at;
  requireThat(
    action === "move" || a.to === undefined,
    "Only moving a marker takes a destination.",
  );
  const to = action === "move" ? frames(a.to) : from;
  requireThat(
    to < deck.length && from < deck.length,
    "That point is outside the track.",
  );
  return { action, row, kind, from, to };
}

type Target = ReturnType<typeof markerTarget>;
function checkEvidence(
  { song, deck }: AnalysisFile,
  a: Args,
  heard: WindowSpec[],
  { from, to, action }: Target,
) {
  const reviewed = oneOf(a.basis ?? "audio", ["audio", "manual"]) === "audio";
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
function replacePoint(
  { song, deck }: AnalysisFile,
  { row, action, kind, from, to }: Target,
) {
  const rows = song.phrases ?? [];
  const next: PhraseMarker | undefined =
    action === "remove"
      ? undefined
      : {
          at: to,
          kind,
          origin: "manual",
          ...(row?.bass_at != null && kind === "drop"
            ? { bass_at: row.bass_at + to - from }
            : {}),
        };
  if (next && action !== "verify") {
    const end = next.bass_at ?? to;
    requireThat(
      end < deck.length &&
        !rows.some(
          (p) => p !== row && p.at <= end && (p.bass_at ?? p.at) >= to,
        ),
      "Choose a time clear of other markers and bass hits.",
    );
  }
  return next;
}

export function markerChange(file: AnalysisFile, a: Args, heard: WindowSpec[]) {
  const target = markerTarget(file, a);
  const { action, row, kind, from, to } = target;
  const reviewed = checkEvidence(file, a, heard, target);
  const primary = primaryDrop(file, a, target);
  const evidence = reviewed ? word(a.evidence, 500) : "";
  const next = replacePoint(file, target);
  const title =
    action === "move"
      ? `Move ${row!.kind} at ${seconds(from)}s to ${kind} at ${seconds(to)}s`
      : `${action === "remove" ? "Remove" : action === "add" ? "Add" : "Reviewed"} ${kind} at ${seconds(from)}s`;
  return {
    action,
    row,
    next,
    primary: !!next && primary,
    from,
    to,
    title,
    evidence,
    reviewed,
  };
}
