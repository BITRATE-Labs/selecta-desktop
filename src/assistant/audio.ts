import type { Deck, Song, PhraseMarker } from "../api";
import { phraseStart } from "../anatomy.ts";
import { isDrop } from "../drop-timing.ts";
import {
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
export function markerChange(
  { song, deck }: AnalysisFile,
  a: Args,
  heard: WindowSpec[],
) {
  only(a, "track action at to kind primary evidence");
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
  requireThat(
    covered(from, song.id, heard, deck.length) &&
      covered(to, song.id, heard, deck.length),
    "Listen across the original and proposed times first.",
  );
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
  const evidence = word(a.evidence, 500);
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
  };
}
