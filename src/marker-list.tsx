import { Empty } from "./empty";
import {
  type Change,
  saveMarkers,
  phraseDraft,
  revisePhrase,
} from "./marker-actions";
import {
  cueRemoval,
  CueRowAction,
  MarkerTrash,
  RemovalDialog,
  type Removal,
} from "./marker-removal";
import { PhrasePin } from "./phrase-pin";
import { reviewKey } from "./assistant/findings";
import { useReviews } from "./assistant/review-state";
import { CueMenu, type CueHit } from "./cue-menu";
import type { MouseEvent } from "react";
import { RestoreImport, type SourceTiming } from "./restore-import";
import {
  filters,
  isPlace,
  markerSpots,
  type MarkerFilter,
  type MarkerSpot,
  type PhraseLine,
} from "./marker-spots";
import { boundaryName, phrasePhase, phraseSymbols } from "./phrase-symbol";
import { roles } from "./indicators";
import { sign } from "./wave-markers";
import { useContext, useLayoutEffect, useMemo, useRef, useState } from "react";
import { clock, HZ, send, type SamplePad, type PhraseMarker } from "./api";
import { reviseMarker, shiftMarkers, type MoveScope } from "./anatomy-edits";
import { sectionAt, sections } from "./anatomy";
import { useAnatomy } from "./use-anatomy";
import { label, look, markers, plainMemory, type Marker } from "./markers";
import {
  changeMarker,
  memoryEdit,
  moveMarker,
  original,
  type Put,
} from "./marker-edits";
import { cueColor } from "./cue-art";
import { MarkerRow } from "./marker-controls";
import {
  CueForm,
  NewMarker,
  PhraseForm,
  title,
  type Kind,
  type MarkerType,
} from "./marker-form";
import { OpenSampler } from "./sample-editor";
import { Icon } from "./icons";
import { stepFrom, type useCursor, type EditorProps } from "./editor-wave";
import type { useMarkerAudition } from "./marker-audition";
import "./phrase-markers.css";

export type { MarkerFilter } from "./marker-spots";
type Undo = {
  change: Change;
  selection?: string;
  at: number;
  filter: MarkerFilter;
};
/** What the waveform and the keyboard ask of the markers. */
type Actions = {
  drop: (key: string, from: number, to: number) => void;
  undo: () => void;
};
export function useMarkerSession(initial?: string) {
  const [history, remember] = useState<Undo[]>([]);
  const [selection, select] = useState(initial);
  const [busy, pending] = useState(false);
  const [menu, menuAt] = useState<CueHit>();
  const actions = useRef<Actions>(null);
  return {
    history,
    remember,
    /** The key of a marker, or "new" for one on the line. */
    selection,
    select,
    busy,
    pending,
    menu,
    menuAt,
    actions,
  };
}
type Props = EditorProps &
  ReturnType<typeof useMarkerSession> & {
    previewSource: (timing: SourceTiming) => void;
    previewGrid?: { rows: PhraseMarker[]; beat: number; grid: number };
    /** Where a new marker lands: the sound if there is any, or the line. */
    here: number;
    markHere: () => void;
    /** Leave the marker. */
    done: () => void;
    cursor: ReturnType<typeof useCursor>;
    listenButton: ReturnType<typeof useMarkerAudition>["listenButton"];
    onChanged: () => void;
    samples: (SamplePad & { marker?: string })[];
    filter: MarkerFilter;
    filterBy: (filter: MarkerFilter) => void;
  };

const phraseKey = (at: number) => "phrase:" + at;
const time = (at: number) => clock(at, true);
const shownBy: Record<MarkerType, MarkerFilter[]> = {
  cue: ["All", "Cues"],
  hot: ["All", "Cues"],
  note: ["All", "Notes"],
  phrase: ["All", "Phrases"],
};
const empty = { edits: [], primary: null, anchor: null };

function rangeSource(saved: Put[], m: Marker) {
  // The loop on a paired import can belong to the memory cue alone.
  return saved.find((p) => p.was?.end === m.end)?.key ?? m.key;
}

function markerAccess(song: Props["song"], draft: boolean, undo?: Undo) {
  const readOnly = "roomGrid" in song || !!song.remote;
  // Draft positions must not become edits against the saved grid.
  // Cues remain independent and may still be edited or undone.
  const fixed = readOnly || !!song.phraseReadOnly;
  return {
    readOnly,
    fixedPhrases: fixed || draft,
    previewing: draft && !fixed,
    canUndo: !!undo && !readOnly && (!draft || Array.isArray(undo.change)),
  };
}

function markerTarget(filter: MarkerFilter, i: number, library?: boolean) {
  if (library)
    return filter === "Phrases" ? { "data-id": "phrase-markers" } : undefined;
  const deck = "deck." + (i + 1);
  switch (filter) {
    case "All":
      return { "data-id": "points" + i, "data-agent": deck + ".cues" };
    case "Phrases":
      return { "data-id": "phrase-markers", "data-agent": deck + ".phrases" };
  }
}

function phraseReview(song: Props["song"], move: (at: number) => void) {
  if (!song.phrase_review?.length) return null;
  return (
    <div className="markerActions">
      {song.phrase_review.map((p, j) => (
        <button key={j} onClick={() => move(p.at)}>
          Review {time(p.at)}
        </button>
      ))}
    </div>
  );
}

export function MarkerList({
  i,
  library,
  song,
  d,
  close,
  cursor,
  samples,
  listenButton,
  onChanged,
  selection,
  select,
  filter,
  filterBy,
  history,
  remember,
  busy,
  pending,
  menu,
  menuAt,
  previewSource,
  previewGrid,
  here,
  markHere,
  done,
  actions: handles,
}: Props) {
  const [error, warn] = useState("");
  const [type, rememberType] = useState<MarkerType>("cue");
  const [more, expand] = useState(false);
  const [removal, ask] = useState<Removal>();
  const [scope, setScope] = useState<MoveScope>("one");
  const open = useContext(OpenSampler);
  const list = useRef<HTMLDivElement>(null);
  const { at } = cursor;
  const cursorTime = time(at);
  const { length, rev } = d;
  const reviewed = useReviews();
  const { id } = song;
  const { rows: savedRows, edits } = useAnatomy(song, d, true);
  const { rows, beat, grid } = previewGrid ?? {
    rows: savedRows,
    beat: (60 * HZ) / d.marks.bpm,
    grid: d.marks.grid,
  };
  const undo = history.at(-1);
  const { readOnly, fixedPhrases, previewing, canUndo } = markerAccess(
    song,
    !!previewGrid,
    undo,
  );
  const parts = useMemo(
    () => sections(rows, length, beat),
    [rows, length, beat],
  );
  const all = useMemo(
    () =>
      markers(song).sort(
        (a, b) => a.at - b.at || Number(a.imported) - Number(b.imported),
      ),
    [song],
  );
  const own = useMemo(
    () => new Set(all.filter((m) => !m.imported).map((m) => m.key)),
    [all],
  );
  const memories = useMemo(
    () =>
      new Set(
        all
          .filter((m) => !m.off && m.memory)
          .flatMap((m) => (m.sourceAt == null ? [m.at] : [m.at, m.sourceAt])),
      ),
    [all],
  );
  const actions = useMemo(
    () =>
      new Map(all.map((m) => [m, readOnly ? undefined : memoryEdit(song, m)])),
    [all, readOnly, song],
  );
  const markerKey = (m: Marker) =>
    (m.imported && own.has(m.key) ? "source:" : "cue:") + m.key;
  const current = all.find((m) => markerKey(m) === selection);
  const index = rows.findIndex((p) => phraseKey(p.at) === selection);
  const phrase = rows[index];
  const origin = (m: Marker) =>
    readOnly ? "Shared" : (m.origin ?? "Rekordbox");
  const draft = phraseDraft(song, edits, d.marks.drop);
  const sampler = useMemo(
    () => samples.filter((s) => s.cut.source === id),
    [samples, id],
  );
  const entries = useMemo(
    () =>
      markerSpots(
        all.filter((m) => m.off !== "hidden"),
        rows,
        sampler,
        filter,
        time,
      ),
    [all, rows, sampler, filter],
  );
  const hidden = useMemo(
    () =>
      markerSpots(
        all.filter((m) => m.off === "hidden"),
        [],
        [],
        filter,
        time,
      ),
    [all, filter],
  );
  const base = library
    ? { id, rev, library: true, from: d.marks }
    : { id, rev, side: i };

  useLayoutEffect(() => {
    list.current
      ?.querySelector("[data-active=true]")
      ?.scrollIntoView({ block: "nearest" });
  }, [selection, cursorTime]);

  // Record the actual answer, including the desk's playhead and joined text.
  // A failed write leaves the history and current selection intact.
  async function save(change: Change, undo?: Undo) {
    if (busy) throw Error("An edit is still saving.");
    warn("");
    pending(true);
    try {
      const previous = await saveMarkers(
        song,
        d,
        i,
        library,
        draft,
        change,
        !!undo,
      );
      remember(
        undo
          ? history.slice(0, -1)
          : [
              ...history.slice(-29),
              {
                change: previous,
                selection: selection === "new" ? undefined : selection,
                at,
                filter,
              },
            ],
      );
      await onChanged();
      if (undo) {
        filterBy(undo.filter);
        select(undo.selection);
        if (undo.selection) cursor.move(undo.at);
      }
    } finally {
      pending(false);
    }
  }
  function run(task: Promise<unknown>) {
    void task.catch((e) => warn(String(e)));
  }
  function edit(change: Change, next?: string) {
    run(
      save(change).then(() => {
        if (next != null) select(next || undefined);
      }),
    );
  }
  function chooseFilter(next: MarkerFilter) {
    filterBy(next);
    select(undefined);
    warn("");
  }
  function show(key: string, frame: number, end?: number | null) {
    select(key);
    setScope("one");
    cursor.move(frame, end);
  }
  async function create(made: Put[] | Kind, type: MarkerType) {
    await save(
      Array.isArray(made)
        ? made
        : revisePhrase(draft, undefined, { at, kind: made, origin: "manual" }),
    );
    if (!shownBy[type].includes(filter)) filterBy("All");
    done();
  }
  async function go(frame: number, key?: string) {
    if (library) return cursor.move(frame);
    if (key) await send("cues", { ...base, action: "go", key });
    else
      await send("control", { change: { ...base, op: "seek", value: frame } });
    close();
  }
  function sendCut(
    start: number,
    end: number | null | undefined,
    name: string,
    marker?: string,
  ) {
    const long = end != null && end - start > HZ * 128;
    const pad = marker && sampler.find((s) => s.marker === marker);
    return (
      <button
        disabled={!open || (!pad && (!end || long || end > length))}
        data-hint={
          long ? "Max 2 min 8 s" : !end ? "Set an end first" : undefined
        }
        onClick={() =>
          open?.(
            pad
              ? { pad: pad.index }
              : {
                  id,
                  deck: library ? undefined : i,
                  name,
                  range: { start, end: end! },
                  marker,
                },
          )
        }
      >
        <Icon name="pads" />
        {pad ? "Sampler " + (pad.index + 1) : "Send to sampler"}
      </button>
    );
  }

  function removeCue(m: Marker, mode: "row" | "memory" | "card") {
    ask(
      cueRemoval(song, m, mode, actions.get(m), (puts) =>
        edit(puts, selection === markerKey(m) ? "" : undefined),
      ),
    );
  }

  const step = (from: number, beats: number, fine: boolean) =>
    stepFrom(from, { grid, bpm: (60 * HZ) / beat }, length, beats, fine);
  function moveCue(m: Marker, to: number) {
    if (to === m.at || (m.end != null && to + m.end - m.at > length)) return;
    const puts = moveMarker(song, m, to);
    edit(puts, "cue:" + puts[0].key);
    cursor.move(to);
  }
  function moveEnd(m: Marker, to: number) {
    if (to !== m.end)
      edit(changeMarker(original(song, m), { end: to > m.at ? to : null }));
  }
  function movePhrase(p: PhraseMarker, to: number) {
    if (to === p.at) return;
    const moved = shiftMarkers(draft, rows, rows.indexOf(p), to, length, scope);
    if (!moved)
      return warn("Move would cross another marker or the track edge.");
    edit(moved, phraseKey(to));
    cursor.move(to);
  }
  function moveBass(p: PhraseMarker, to: number) {
    const next = rows[rows.indexOf(p) + 1]?.at ?? length;
    if (to > p.at && to < next) revise(p, { ...p, bass_at: to });
  }
  // The key says what was pulled, its frame which end of it.
  function drop(key: string, from: number, to: number) {
    const m = all.find((m) => markerKey(m) === key);
    const p = rows.find((p) => phraseKey(p.at) === key);
    if (busy) return;
    if (m) return from === m.at ? moveCue(m, to) : moveEnd(m, to);
    if (p && !fixedPhrases)
      return from === p.at ? movePhrase(p, to) : moveBass(p, to);
  }
  function takeBack() {
    if (undo && canUndo && !busy) run(save(undo.change, undo));
  }
  useLayoutEffect(() => {
    handles.current = { drop, undo: takeBack };
    return () => {
      handles.current = null;
    };
  });
  const goButton = (at: number, key?: string) => (
    <button
      type="button"
      data-id={key && "go-" + key}
      disabled={at >= length}
      onClick={() => run(go(at, key))}
    >
      Go
    </button>
  );

  function cueForm(m: Marker) {
    const saved = original(song, m);
    const fixed = m.imported && !isPlace(m);
    const shadowed = fixed && saved.some((p) => own.has(p.key));
    const rangeKey = rangeSource(saved, m);
    const previewMemory = previewGrid && m.imported && plainMemory(m);
    const jumpKey = isPlace(m) || previewMemory ? undefined : rangeKey;
    const restoring = fixed && m.off === "hidden";
    return (
      <CueForm
        key={markerKey(m)}
        song={song}
        marker={m}
        saved={saved}
        source={
          fixed
            ? (readOnly ? "Shared" : "From " + origin(m)) +
              (shadowed ? " · A local marker uses this key" : "")
            : undefined
        }
        blocked={readOnly || shadowed || busy}
        edit={edit}
        save={save}
        step={(n, fine) => moveCue(m, step(m.at, n, fine))}
        stepEnd={(n, fine) => moveEnd(m, step(m.end ?? m.at, n, fine))}
        remove={() =>
          restoring
            ? edit(changeMarker(saved, { hidden: false }), "")
            : removeCue(m, "card")
        }
        close={done}
        more={more}
        expand={() => expand(!more)}
        go={!library && m.off !== "hidden" && goButton(m.at, jumpKey)}
        sampler={sendCut(m.at, m.end, label(m), rangeKey)}
        original={
          m.sourceAt != null && (
            <MarkerRow label="Original">
              <time>{time(m.sourceAt)}</time>
              {listenButton(m.sourceAt, origin(m))}
              <button
                type="button"
                data-id={"keep-original-" + m.key}
                data-hint="Keep the exact imported time as a local cue"
                onClick={() => moveCue(m, m.sourceAt!)}
              >
                Use original
              </button>
            </MarkerRow>
          )
        }
      />
    );
  }

  function phraseName(p: PhraseMarker) {
    const part = sectionAt(parts, p.at);
    return part ? part.name + " " + part.phrase + "/" + part.of : title(p.kind);
  }
  function revise(row?: PhraseMarker, next?: PhraseMarker, primary = false) {
    edit(
      revisePhrase(draft, row, next, primary),
      next ? phraseKey(next.at) : "",
    );
  }

  function removePhrase(p: PhraseMarker, bass = false) {
    const detail = bass
      ? "The drop will stay in place."
      : [
          p.bass_at != null && "This also removes the bass marker.",
          memories.has(p.at) && "The memory cue will stay in place.",
        ]
          .filter(Boolean)
          .join(" ");
    ask({
      title: bass ? "Remove bass marker?" : "Remove " + phraseName(p) + "?",
      at: bass ? p.bass_at! : p.at,
      phrase: true,
      detail,
      apply: () =>
        revise(
          p,
          bass ? { at: p.at, kind: p.kind, origin: "manual" } : undefined,
        ),
    });
  }

  function phraseEnd(at: number, part: ReturnType<typeof sectionAt>) {
    return Math.min(
      rows[index + 1]?.at ?? length,
      part?.lines.find((line) => line.at > at)?.at ?? part?.end ?? length,
    );
  }

  function phraseForm(p: PhraseMarker) {
    const name = phraseName(p);
    const part = sectionAt(parts, p.at);
    const end = phraseEnd(p.at, part);
    if (previewing)
      return <small>Save or reset the grid to edit phrases.</small>;
    return (
      <PhraseForm
        phrase={p}
        name={name}
        kind={(part?.name.toLowerCase() ?? p.kind) as Kind}
        length={Number(((end - p.at) / beat / 4).toFixed(2))}
        finding={reviewed.size ? reviewed.get(reviewKey(d, p)) : undefined}
        blocked={busy || fixedPhrases}
        primary={draft.primary === p.at}
        anchor={draft.anchor}
        scope={scope}
        setScope={setScope}
        step={(n, fine) => movePhrase(p, step(p.at, n, fine))}
        stepBass={(n, fine) => moveBass(p, step(p.bass_at ?? p.at, n, fine))}
        revise={(next, primary) => revise(p, next, primary)}
        remove={(bass) => removePhrase(p, bass)}
        setAnchor={(at) =>
          edit({
            ...draft,
            anchor: at,
            edits:
              at == null || p.origin === "manual"
                ? edits
                : reviseMarker(edits, p, p),
          })
        }
        go={!library && goButton(p.at)}
        sampler={sendCut(p.at, end, name)}
        more={more}
        expand={() => expand(!more)}
      />
    );
  }

  function cueSummary(m: Marker) {
    return [
      m.memory && label(m) !== "Memory cue" && "Memory cue",
      m.slot != null && "Pad " + (m.slot + 1),
      isPlace(m) && "Note",
      m.end != null && "to " + time(m.end),
      m.imported && origin(m),
      m.off === "hidden" ? "hidden" : m.off && "local cue on pad",
      m.note,
    ]
      .filter(Boolean)
      .join(" · ");
  }

  function context(e: MouseEvent, at: number) {
    if (readOnly || busy) return;
    e.preventDefault();
    e.stopPropagation();
    menuAt({
      x: e.clientX,
      y: e.clientY,
      parent: e.currentTarget.closest("dialog"),
      cue: at,
      section: at,
    });
  }
  function cueRow(m: Marker) {
    const key = markerKey(m);
    const info = cueSummary(m);
    const memory = actions.get(m);
    const art = look(m);
    return (
      <div className="cueChoice" key={key}>
        <button
          data-cue={m.key}
          onContextMenu={m.off ? undefined : (e) => context(e, m.at)}
          data-agent-secret={isPlace(m) || undefined}
          className={
            "bare editorShow" + (m.off === "hidden" ? " mutedCue" : "")
          }
          aria-label={label(m) + " at " + time(m.at)}
          data-id={
            (key.startsWith("source:") ? "show-import-" : "show-") + m.key
          }
          onClick={() => show(key, m.at, m.end)}
          aria-expanded={selection === key}
        >
          <i style={{ color: cueColor(art.ink) }}>
            {sign(m) ? (
              <b className="cueSign">{sign(m)}</b>
            ) : (
              <Icon name={art.icon} />
            )}
          </i>
          <span className="editorName">
            <strong>{label(m)}</strong>
            {info && (
              <small data-agent-secret={m.note ? true : undefined}>
                {info}
              </small>
            )}
          </span>
        </button>
        {!readOnly && !key.startsWith("source:") && (
          <CueRowAction
            marker={m}
            memory={memory}
            busy={busy}
            ask={() => removeCue(m, "row")}
            restore={() =>
              edit(
                memory ?? changeMarker(original(song, m), { hidden: false }),
                selection === key ? "" : undefined,
              )
            }
          />
        )}
      </div>
    );
  }
  function phraseDetail(
    p: PhraseMarker,
    phase: ReturnType<typeof phrasePhase> | "bass",
  ) {
    if (phase === "bass")
      return Number(((p.bass_at! - p.at) / beat).toFixed(2)) + " beats later";
    if (p.at === draft.anchor) return "Anchor";
    if (p.at === song.primary_drop) return "Primary";
    return boundaryName(phase);
  }
  function phraseRow({ phrase: p, bass }: PhraseLine) {
    const frame = bass ? p.bass_at! : p.at;
    const name = bass ? "Bass" : phraseName(p);
    const phase = bass ? "bass" : phrasePhase(p, parts);
    const key = phraseKey(p.at);
    return (
      <div key={key + (bass ? ":bass" : "")} className="cueChoice">
        <button
          data-phase={phase}
          onContextMenu={(e) => context(e, frame)}
          className="bare editorShow"
          aria-label={name + " at " + time(frame)}
          aria-expanded={selection === key && !bass}
          onClick={() => show(key, frame)}
        >
          <PhrasePin phase={phase} manual={p.origin === "manual"} />
          <span className="editorName">
            <strong
              style={
                phraseSymbols[phase].turn
                  ? { color: roles.drop.ink }
                  : undefined
              }
            >
              {name}
            </strong>
            <small>{phraseDetail(p, phase)} </small>
          </span>
        </button>
        {!fixedPhrases && (
          <MarkerTrash
            id={(bass ? "remove-bass-" : "remove-phrase-") + frame}
            label={bass ? "bass marker" : name}
            at={frame}
            disabled={busy}
            ask={() => removePhrase(p, bass)}
          />
        )}
      </div>
    );
  }
  function padRow(pad: Props["samples"][number]) {
    return (
      <div key={pad.index} className="samplerLine">
        <button
          className="bare editorShow"
          onClick={() => cursor.move(pad.cut.start, pad.cut.end)}
        >
          <Icon name="pads" />
          <span className="editorName">
            <strong>Sampler {pad.index + 1}</strong>
            <small>to {time(pad.cut.end)}</small>
          </span>
        </button>
        <button disabled={!open} onClick={() => open?.({ pad: pad.index })}>
          Edit cut
        </button>
        {pad.marker && (
          <button
            disabled={busy}
            onClick={() =>
              run(
                send("sample_edit", {
                  index: pad.index,
                  unlink: pad.marker,
                  cut: pad.cut,
                }),
              )
            }
          >
            Unlink
          </button>
        )}
      </div>
    );
  }

  function spotRow(spot: MarkerSpot) {
    const { cues, phrases: lines, pads, at: frame } = spot;
    const line = lines[0];
    const name = line
      ? line.bass
        ? "Bass"
        : phraseName(line.phrase)
      : cues.length
        ? label(cues[0])
        : "";
    return (
      <div
        key={spot.time}
        className={"editorEntry" + (line ? " phraseRow" : "")}
        data-active={cursorTime === spot.time}
        data-frame={frame}
        data-bass={line?.bass}
      >
        <time>{spot.time}</time>
        {name && frame < length && listenButton(frame, name)}
        <div className="markerChoices">
          {lines.map(phraseRow)}
          {cues.map(cueRow)}
          {pads.map(padRow)}
        </div>
      </div>
    );
  }
  const phrases = filter === "Phrases";
  function point() {
    if (current) return cueForm(current);
    const adding = selection === "new";
    if ((!phrase && !adding) || readOnly) return null;
    return (
      <NewMarker
        song={song}
        at={at}
        step={adding ? (n, fine) => cursor.move(step(at, n, fine)) : undefined}
        last={phrase && type === "phrase" ? "cue" : type}
        remember={rememberType}
        phrase={phrase && (at === phrase.bass_at ? "Bass" : phraseName(phrase))}
        memory={memories.has(at)}
        canPhrase={
          !fixedPhrases &&
          !!song.phrases &&
          !rows.some((p) => p.at <= at && at <= (p.bass_at ?? p.at))
        }
        busy={busy}
        focus={adding}
        create={create}
        close={done}
      >
        {phrase && phraseForm(phrase)}
      </NewMarker>
    );
  }
  function idle() {
    if (readOnly) return <small>Shared markers are read-only</small>;
    return (
      <>
        <button
          type="button"
          className="primary"
          data-id="new-marker"
          disabled={busy}
          onClick={markHere}
        >
          <Icon name="plus" />
          Marker at <time>{time(here)}</time>
          <kbd>M</kbd>
        </button>
        <small className="editorHint">
          <kbd>Alt</kbd> + click for exact placement
        </small>
      </>
    );
  }
  return (
    <div className="cueList editorCues">
      <div className="markerBand">{point() ?? idle()}</div>
      <div className="markerBar">
        <div className="markerFilters" role="group" aria-label="Filter markers">
          {filters.map((f) => (
            <button
              key={f}
              aria-pressed={filter === f}
              {...markerTarget(f, i, library)}
              onClick={() => chooseFilter(f)}
            >
              {f}
            </button>
          ))}
        </div>
        {phrases && previewing && (
          <small>Save or reset the grid to edit phrases.</small>
        )}
        {phrases && !fixedPhrases && (
          <button
            type="button"
            disabled={
              busy ||
              (!edits.length && draft.primary == null && draft.anchor == null)
            }
            onClick={() => edit(empty, "")}
          >
            Reset phrases
          </button>
        )}
        <span className="grow" />
        {song.source && !readOnly && (
          <RestoreImport
            base={base}
            busy={busy}
            preview={previewSource}
            saveCues={save}
          />
        )}
        <button
          disabled={busy || !canUndo}
          data-hint="Ctrl+Z"
          onClick={takeBack}
        >
          Undo
        </button>
      </div>
      {error && (
        <div role="alert" className="bad">
          {error}
        </div>
      )}
      {phrases && phraseReview(song, cursor.move)}
      <div className="markerBody">
        <div className="editorEntries phraseEntries" ref={list}>
          {entries.map(spotRow)}
          {hidden.length > 0 && (
            <details className="hiddenCues">
              <summary>
                Hidden cues ({hidden.reduce((n, row) => n + row.cues.length, 0)}
                )
              </summary>
              {hidden.map(spotRow)}
            </details>
          )}
          {!entries.length && !hidden.length && (
            <Empty
              icon="addFlag"
              state={phrases && !song.phrases && "busy"}
              name={
                phrases && !song.phrases
                  ? "Loading phrase markers…"
                  : "No markers yet"
              }
            />
          )}
        </div>
      </div>
      {menu && (
        <CueMenu
          hit={menu}
          draft={draft}
          rows={rows}
          focus={({ key, at, end }) => {
            filterBy("All");
            show(key, at, end);
          }}
          save={edit}
          close={() => menuAt(undefined)}
          song={song}
          fixed={fixedPhrases}
          disabled={busy}
        />
      )}
      {removal && (
        <RemovalDialog
          request={removal}
          close={() => ask(undefined)}
          busy={busy}
          readOnly={readOnly}
          fixedPhrases={fixedPhrases}
        />
      )}
    </div>
  );
}
