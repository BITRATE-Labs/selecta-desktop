import { cueReporter } from "./analytics-runtime";
import { markerReport } from "./cue-report";
import {
  type Deck,
  type PhraseMarker,
  type Song,
  type Side,
  send,
} from "./api";
import { type MarkerDraft, reviseMarker } from "./anatomy-edits";
import { type Put, inverse } from "./marker-edits";

export type Change = Put[] | MarkerDraft;

export function phraseDraft(
  song: Song,
  edits: MarkerDraft["edits"],
  drop: number,
): MarkerDraft {
  return {
    edits,
    primary:
      song.mine?.primary_drop ??
      (song.mine?.phrases == null && drop > 0 ? drop : null),
    anchor: song.mine?.phrase_anchor ?? null,
  };
}

export function revisePhrase(
  draft: MarkerDraft,
  row?: PhraseMarker,
  next?: PhraseMarker,
  primary = false,
): MarkerDraft {
  return {
    edits: reviseMarker(draft.edits, row, next),
    primary: primary
      ? next!.at
      : row?.at === draft.primary && next?.kind !== "drop"
        ? null
        : draft.primary,
    anchor: !next && row?.at === draft.anchor ? null : draft.anchor,
  };
}

// Every entry point uses the same revision checks, undo data and opt-in reporting.
export async function saveMarkers(
  song: Song,
  d: Deck,
  side: Side,
  library: boolean | undefined,
  draft: MarkerDraft,
  change: Change,
  undo = false,
): Promise<Change> {
  const { id } = song;
  const { rev } = d;
  const base = library
    ? { id, rev, library: true, from: d.marks }
    : { id, rev, side };
  const report = cueReporter();
  if (Array.isArray(change)) {
    const result = await send<Put[]>("cues", {
      ...base,
      action: "put",
      puts: change,
    });
    report?.(() => markerReport(song, d.marks, result, undo));
    return inverse(result);
  }
  await send("cues", {
    ...base,
    action: "phrases",
    phrases: change.edits,
    primary_drop: change.primary,
    phrase_anchor: change.anchor,
  });
  report?.(() => markerReport(song, d.marks, change, undo));
  return draft;
}
