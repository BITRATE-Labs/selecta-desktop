import {
  offerUndo,
  send,
  type Deck,
  type PhraseMarker,
  type Song,
} from "../api";
import { sectionAt, sections } from "../anatomy";
import { trackOverrides } from "../anatomy-edits";
import { phraseDraft, saveMarkers } from "../marker-actions";
import { exactId } from "../rekordbox";
import { landmarks } from "../smart-snap";
import {
  applyEdit,
  markerChange,
  placeDrop,
  windows,
  type AnalysisFile,
  type MarkerEdit,
} from "./audio";
import { leftover } from "./marker-move";
import {
  Guidance,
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
      "Always allow also covers later requests to listen. Change it in Settings, Privacy.",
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
function editPrompt(
  song: Song,
  edit: MarkerEdit,
  draft: Draft,
  change: Draft,
  bulk: boolean,
): Consent {
  const { row, next, title, evidence } = edit;
  const lines = [nameOf(song), evidence].filter(Boolean);
  if (edit.action === "move")
    for (const p of edit.cleared)
      lines.push(`Clears the ${p.kind} at ${seconds(p.at)}s.`);
  if (row?.bass_at != null && row.bass_at !== next?.bass_at)
    lines.push(
      next?.bass_at != null
        ? `Bass moves to ${seconds(next.bass_at)}s`
        : "This removes the bass marker too.",
    );
  if (change.primary !== draft.primary)
    lines.push(
      change.primary == null
        ? "Clear the primary drop."
        : "Set this as the primary drop.",
    );
  return { kind: bulk ? "delete" : "change", title, lines };
}

const has = (file: AnalysisFile, p?: PhraseMarker) =>
  !!p && !!file.song.phrases?.some((q) => q.at === p.at && q.kind === p.kind);

/** What the track says now, in the sections the DJ sees. */
function sectionsNow({ song, deck }: AnalysisFile, around: number[]) {
  const parts = sections(
    song.phrases ?? [],
    deck.length,
    (60 * hz) / deck.marks.bpm,
  );
  const seen = new Set(
    around.flatMap((at) => [sectionAt(parts, at), sectionAt(parts, at - 1)]),
  );
  return [...new Map([...seen].map((p) => [p?.start, p])).values()]
    .filter((p) => p !== undefined)
    .sort((a, b) => a.start - b.start)
    .map(({ name, start, end, of }) => ({
      section: name,
      from: seconds(start),
      to: seconds(end),
      phrases: of,
    }));
}

/** Read the markers again and judge the edit by what is there. */
function outcome(edited: AnalysisFile, edit: MarkerEdit) {
  const { row, next, primary } = edit;
  const gone =
    edit.action === "move"
      ? [row, ...edit.cleared]
      : edit.action === "remove"
        ? [row]
        : [];
  const problems = [
    next && !has(edited, next) && `no ${next.kind} at ${seconds(next.at)}s`,
    ...gone.map(
      (p) =>
        has(edited, p) &&
        p!.at !== next?.at &&
        `still a ${p!.kind} at ${seconds(p!.at)}s`,
    ),
    primary &&
      edited.song.primary_drop !== next?.at &&
      "a different primary drop",
  ].filter((x) => typeof x === "string");
  const points = [row?.at, next?.at].filter((at) => at !== undefined);
  return {
    problems,
    now: {
      primaryDrop:
        edited.song.primary_drop == null
          ? undefined
          : seconds(edited.song.primary_drop),
      sections: sectionsNow(edited, points),
    },
  };
}

function savedMarker(song: Song, edited: AnalysisFile, edit: MarkerEdit) {
  const { problems, now } = outcome(edited, edit);
  if (problems.length)
    throw new Guidance(
      "Saved, but the track now has " +
        problems.join(" and ") +
        ". It has a primary drop at " +
        (now.primaryDrop ?? "no point") +
        "s. Tell the DJ what is there now.",
    );
  const saved = receipt(edit.title + " · " + nameOf(song));
  const { next, reviewed, evidence } = edit;
  return {
    ...saved,
    result: {
      ...saved.result,
      saved: true,
      ...(edit.action === "move" && {
        moved: {
          kind: edit.next.kind,
          from: seconds(edit.from),
          to: seconds(edit.next.at),
          beats: edit.beats,
        },
        oldPoint: leftover(edit, edit.row)
          ? "now a plain phrase line in the section before or after"
          : "gone",
      }),
      now,
    },
    reviews: next && reviewed ? [finding(edited, next, evidence)] : undefined,
  };
}

// Edits Ask made, one entry per request. Undo puts back everything that
// request changed, also after the toast is gone.
type Touched = { song: Song; before: Draft; rows: string; saved: string };
type Step = Map<string, Touched>;
const steps: Step[] = [];
const rowsOf = (song: Pick<Song, "phrases" | "primary_drop">) =>
  JSON.stringify([song.phrases, song.primary_drop ?? null]);

async function readAgain(song: Song): Promise<AnalysisFile> {
  const fresh = await send<
    { deck: Deck } & Pick<Song, "phrases" | "primary_drop">
  >("analysis", { id: song.id, library: true });
  return { deck: fresh.deck, song: { ...song, ...fresh } };
}
async function restore(desk: Desk, step: Step) {
  const now = new Map<string, AnalysisFile>();
  for (const [id, { song, saved }] of step) {
    const file = await readAgain(song);
    requireThat(revision(file) === saved, stale);
    now.set(id, file);
  }
  for (const [id, { song, before, rows }] of step) {
    const file = now.get(id)!;
    await saveMarkers(song, file.deck, 0, true, before, before, true);
    requireThat(
      rowsOf((await readAgain(song)).song) === rows,
      "Undo saved, but the markers differ from before. Check the track.",
    );
  }
  const at = steps.indexOf(step);
  if (at >= 0) steps.splice(at, 1);
  await desk.read().reload();
}
export const lastStep = () => steps.at(-1);

async function undoLast(desk: Desk, a: Args, approve: Approval) {
  // One request can cover several tracks, and Undo takes all of it.
  only(a, "action track");
  const step = lastStep();
  requireThat(step, "There is no marker edit of mine to undo.");
  const names = [...step.values()].map(({ song }) => nameOf(song));
  await approve({ kind: "change", title: "Undo marker edits", lines: names });
  requireThat(step === lastStep(), stale);
  await restore(desk, step);
  await refresh(desk);
  return receipt("Undid marker edits · " + names.join(", "));
}

// Clearing a track marker by marker is a bulk edit, however it is asked.
const freeRemovals = 2;

export function markerTools(desk: Desk) {
  const inspected = new Map<string, string>();
  const step: Step = new Map();
  let removals = 0;
  function keep(file: AnalysisFile, before: Draft, edited: AnalysisFile) {
    const { id } = file.song;
    const first = step.get(id);
    step.set(id, {
      song: edited.song,
      before: first?.before ?? before,
      rows: first?.rows ?? rowsOf(file.song),
      saved: revision(edited),
    });
    if (!steps.includes(step)) steps.push(step);
    if (steps.length > 20) steps.shift();
  }
  return async (
    tool: string,
    a: Args,
    approve: Approval,
    heard: WindowSpec[],
  ) => {
    if (tool === "marker" && a.action === "undo")
      return undoLast(desk, a, approve);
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
    if (edit.action === "unchanged")
      return { result: { unchanged: true, primaryDrop: seconds(edit.at) } };
    if (edit.action === "verify")
      return {
        result: { reviewed: seconds(edit.row!.at) },
        reviews: [finding(file, edit.row!, edit.evidence)],
      };
    const draft = startDraft(file);
    const change = applyEdit(draft, edit);
    const bulk = edit.action === "remove" && ++removals > freeRemovals;
    await approve(editPrompt(song, edit, draft, change, bulk));
    requireThat(
      revision(await analysis(desk, a.track)) === revision(file),
      stale,
    );
    await saveMarkers(song, deck, 0, true, draft, change);
    await refresh(desk);
    const edited = await analysis(desk, a.track);
    // Later edits in this request work from what was just saved.
    inspected.set(id, revision(edited));
    keep(file, draft, edited);
    offerUndo({
      text: step.size > 1 || removals > 1 ? "Changed markers" : edit.title,
      undo: () => restore(desk, step),
    });
    return savedMarker(song, edited, edit);
  };
}
