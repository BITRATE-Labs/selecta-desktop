import { offerUndo, send, type Deck, type Song } from "../api";
import { shiftMarkers, trackOverrides } from "../anatomy-edits";
import { phraseDraft, revisePhrase, saveMarkers } from "../marker-actions";
import { exactId } from "../rekordbox";
import { landmarks } from "../smart-snap";
import { markerChange, placeDrop, windows, type AnalysisFile } from "./audio";
import {
  hz,
  only,
  requireThat,
  seconds,
  items,
  object,
  type Args,
} from "./input";
import { reviewKey } from "./findings";
import { currentReviews } from "./review-state";
import { nameOf, page } from "./library";
import { local, receipt, refresh, stale, type Desk } from "./desk";
import type { Approval, Consent, WindowSpec } from "./turn";

export async function analysis(
  desk: Desk,
  ref: unknown,
): Promise<AnalysisFile> {
  const t = local(desk.dir, ref),
    id = await exactId(t.id);
  desk.account.valid();
  const data = await send<
    Pick<
      Song,
      | "analysis"
      | "phrases"
      | "primary_drop"
      | "damaged_seconds"
      | "phrase_review"
    > & { deck: Deck }
  >("analysis", { id, library: true });
  desk.account.valid();
  requireThat(data?.deck, "The desk could not read this track’s analysis.");
  const { deck, ...details } = data;
  const song = local(desk.dir, ref);
  requireThat(song.path === t.path && deck.id === id && deck.length > 0, stale);
  return { song: { ...song, id, ...details, marks: deck.marks }, deck };
}
function revision({ deck, song }: AnalysisFile) {
  return JSON.stringify([
    deck.id,
    deck.rev,
    deck.length,
    deck.marks,
    song.phrases,
    song.primary_drop,
    song.mine?.phrases,
    song.mine?.phrase_anchor,
  ]);
}
function describe(file: AnalysisFile, a: Args) {
  const { deck: d, song } = file;
  const { bpm, cue, grid } = d.marks;
  const markers = page(song.phrases ?? [], a, 80);
  const points = landmarks(d, song, true)
    .filter((p) => !p.role)
    .slice(0, 24);
  return {
    seconds: seconds(d.length),
    bpm,
    cue: seconds(cue),
    grid: seconds(grid),
    hasGrid: d.has_grid,
    primaryDrop:
      song.primary_drop != null
        ? seconds(song.primary_drop)
        : d.marks.drop > 0
          ? seconds(d.marks.drop)
          : undefined,
    damagedSeconds: song.damaged_seconds,
    cues: points.map((p) => ({ at: seconds(p.at), slot: p.slot })),
    markers: {
      ...markers,
      rows: markers.rows.map((p) => ({
        at: seconds(p.at),
        kind: p.kind,
        origin: p.origin,
        reviewed: currentReviews().get(reviewKey(d, p)),
        bass: p.bass_at == null ? undefined : seconds(p.bass_at),
      })),
    },
  };
}

async function listen(
  desk: Desk,
  file: AnalysisFile,
  a: Args,
  approve: Approval,
  heard: WindowSpec[],
) {
  const { song, deck } = file;
  const { id } = song;
  const clips = windows(id, deck.length, a);
  requireThat(
    clips.every(
      (clip, n) =>
        ![...heard, ...clips.slice(0, n)].some(
          (old) =>
            old.id === clip.id &&
            Math.min(clip.at + clip.length, old.at + old.length) -
              Math.max(clip.at, old.at) >=
              Math.min(clip.length, old.length) * 0.8,
        ),
    ),
    "This passage was already requested. Use the existing evidence.",
  );
  const ranges = clips.map(
    (c) => seconds(c.at) + "s to " + seconds(c.at + c.length) + "s",
  );
  await approve({
    kind: "audio",
    title: "Send excerpts to Astra?",
    lines: [
      nameOf(song),
      ...ranges,
      "Always allow also covers future excerpts on this account. Turn Audio off to ask again.",
    ],
  });
  requireThat(
    revision(await analysis(desk, a.track)) === revision(file),
    stale,
  );
  return {
    result: {
      track: a.track,
      ranges,
      listen:
        "Audio follows. Use absolute source seconds, including in earlierFindings on another listen. The strongest local level changes are timing hints only. Compare what you hear with the grid and the whole arrangement.",
    },
    clips,
  };
}

function finding(
  { song, deck }: AnalysisFile,
  point: NonNullable<Song["phrases"]>[number],
  evidence: string,
) {
  return {
    key: reviewKey(deck, point),
    at: seconds(point.at),
    kind: point.kind,
    evidence,
    track: nameOf(song),
  };
}

function verifyMarkers(file: AnalysisFile, a: Args, heard: WindowSpec[]) {
  only(a, "track findings");
  const reviews = items(a.findings, 16).map((value) => {
    const input = object(value);
    only(input, "at kind evidence");
    const check = markerChange(file, { ...input, action: "verify" }, heard);
    return finding(file, check.row!, check.evidence);
  });
  requireThat(
    new Set(reviews.map((r) => r.key)).size === reviews.length,
    "Choose each marker once.",
  );
  return { result: { reviewed: reviews.map((r) => r.at) }, reviews };
}

type Placement = ReturnType<typeof placeDrop>;
type Edit = Placement | ReturnType<typeof markerChange>;

function dropPlacement(edit: Edit) {
  return "keep" in edit ? edit : undefined;
}

function startDraft({ song, deck }: AnalysisFile) {
  requireThat(
    !song.phraseReadOnly &&
      !("roomGrid" in song) &&
      !song.damaged_seconds &&
      deck.marks.bpm > 0,
    "This analysis cannot be edited.",
  );
  const { drop, bpm } = deck.marks;
  return phraseDraft(song, trackOverrides(song, drop, (60 * hz) / bpm), drop);
}

type Draft = ReturnType<typeof phraseDraft>;
function reviseDraft({ song, deck }: AnalysisFile, draft: Draft, edit: Edit) {
  const placement = dropPlacement(edit);
  const { row, next, primary } = edit;
  let base = draft;
  if (placement?.from != null) {
    const { prior, keep, from } = placement;
    const original = prior ?? {
      at: from,
      kind: "drop" as const,
      origin: "manual" as const,
    };
    base = revisePhrase(draft, prior, keep ? original : undefined);
  }
  let change = revisePhrase(base, row, next, primary);
  if (row && next && row.at !== next.at) {
    const rows = song.phrases ?? [];
    const shifted = shiftMarkers(
      draft,
      rows,
      rows.indexOf(row),
      next.at,
      deck.length,
      "one",
    );
    requireThat(shifted, "Keep this marker between the adjacent sections.");
    change = revisePhrase(shifted, { ...row, at: next.at }, next, primary);
  }
  return change;
}

function editPrompt(
  song: Song,
  edit: Edit,
  draft: Draft,
  change: Draft,
): Consent {
  const { row, next, title, evidence } = edit;
  const placement = dropPlacement(edit);
  const lines = [nameOf(song), evidence].filter(Boolean);
  if (row?.bass_at != null && row.bass_at !== next?.bass_at)
    lines.push(
      next?.bass_at != null
        ? `Bass moves to ${seconds(next.bass_at)}s`
        : "This removes the bass marker too.",
    );
  if (!placement && change.primary !== draft.primary)
    lines.push(
      change.primary == null
        ? "Clear the primary drop."
        : "Set this as the primary drop.",
    );
  const removing = !next || (placement?.from != null && !placement.keep);
  return { kind: removing ? "delete" : "change", title, lines };
}

function verifyEdit(edited: AnalysisFile, edit: Edit) {
  const { row, next, primary } = edit;
  const placement = dropPlacement(edit);
  const changed = edited.song.phrases?.find(
    (p) => next && p.at === next.at && p.kind === next.kind,
  );
  const hasOriginal =
    placement?.from != null &&
    edited.song.phrases?.some(
      (p) => p.at === placement.from && p.kind === "drop",
    );
  requireThat(
    (next
      ? changed
      : !edited.song.phrases?.some(
          (p) => p.at === row?.at && p.kind === row?.kind,
        )) &&
      (!primary || edited.song.primary_drop === next?.at) &&
      (placement?.from == null || !!hasOriginal === placement.keep),
    "The saved markers differ from the requested edit. Check the track or use Undo.",
  );
  return { changed, hasOriginal };
}

function savedMarker(song: Song, edited: AnalysisFile, edit: Edit) {
  const { title, reviewed, evidence } = edit;
  const placement = dropPlacement(edit);
  const { changed, hasOriginal } = verifyEdit(edited, edit);
  const savedEdit = receipt(title + " · " + nameOf(song));
  return {
    ...savedEdit,
    result: {
      ...savedEdit.result,
      saved: true,
      ...(placement && {
        previousPrimaryDrop:
          placement.from == null ? undefined : seconds(placement.from),
        savedPrimaryDrop: seconds(placement.next.at),
        originalKept: !!hasOriginal,
        reusedMarker: placement.row?.kind,
      }),
    },
    reviews:
      changed && reviewed ? [finding(edited, changed, evidence)] : undefined,
  };
}

function undoMarker(
  desk: Desk,
  edited: AnalysisFile,
  title: string,
  draft: Draft,
  change: Draft,
) {
  const id = edited.song.id;
  const saved = revision(edited);
  offerUndo({
    text: title,
    undo: async () => {
      const fresh = await send<
        { deck: Deck } & Pick<Song, "phrases" | "primary_drop">
      >("analysis", { id, library: true });
      const now = { deck: fresh.deck, song: { ...edited.song, ...fresh } };
      requireThat(revision(now) === saved, stale);
      await saveMarkers(edited.song, now.deck, 0, true, change, draft, true);
      await desk.read().reload();
    },
  });
}

export function markerTools(desk: Desk) {
  const inspected = new Map<string, string>();
  return async (
    tool: string,
    a: Args,
    approve: Approval,
    heard: WindowSpec[],
  ) => {
    const file = await analysis(desk, a.track);
    const { song, deck } = file;
    const { id } = song;
    if (tool === "inspect") {
      only(a, "track offset limit");
      inspected.set(id, revision(file));
      return { result: describe(file, a) };
    }

    if (tool === "listen") return listen(desk, file, a, approve, heard);
    if (tool !== "set_drop")
      requireThat(
        inspected.get(id) === revision(file),
        "Inspect the current markers first.",
      );
    if (tool === "verify_markers") return verifyMarkers(file, a, heard);
    const edit =
      tool === "set_drop" ? placeDrop(file, a) : markerChange(file, a, heard);
    const { action, row, evidence, title } = edit;
    if (action === "verify")
      return {
        result: { reviewed: seconds(row!.at) },
        reviews: [finding(file, row!, evidence)],
      };
    const draft = startDraft(file);
    if (
      "prior" in edit &&
      edit.from == null &&
      edit.prior &&
      song.primary_drop === edit.next.at
    )
      return {
        result: { unchanged: true, primaryDrop: seconds(edit.prior.at) },
      };
    const change = reviseDraft(file, draft, edit);
    await approve(editPrompt(song, edit, draft, change));
    requireThat(
      revision(await analysis(desk, a.track)) === revision(file),
      stale,
    );
    await saveMarkers(song, deck, 0, true, draft, change);
    await refresh(desk);
    const edited = await analysis(desk, a.track);
    inspected.delete(id);
    undoMarker(desk, edited, title, draft, change);
    return savedMarker(song, edited, edit);
  };
}
