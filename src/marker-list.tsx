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
import { useContext, useLayoutEffect, useMemo, useRef, useState } from "react";
import { clock, HZ, send, type SamplePad, type PhraseMarker } from "./api";
import {
  kinds,
  reviseMarker,
  shiftMarkers,
  type MoveScope,
} from "./anatomy-edits";
import { sectionAt, sections } from "./anatomy";
import { useAnatomy } from "./use-anatomy";
import { label, look, markers, plainMemory, type Marker } from "./markers";
import {
  assignPad,
  changeMarker,
  memoryEdit,
  moveMarker,
  newMarker,
  original,
  type Put,
} from "./marker-edits";
import { cueColor } from "./cue-art";
import { Assignment, CueStyle, MarkerName } from "./cue-style";
import { MarkerRange, PhrasePosition, DropControls } from "./marker-controls";
import { NoteCard } from "./note-card";
import { OpenSampler } from "./sample-editor";
import { Icon } from "./icons";
import type { useCursor, EditorProps } from "./editor-wave";
import type { useMarkerAudition } from "./marker-audition";
import "./phrase-markers.css";

export type { MarkerFilter } from "./marker-spots";
type Undo = { change: Change; selection?: string; filter: MarkerFilter };
export function useMarkerSession(initial?: string) {
  const [history, remember] = useState<Undo[]>([]);
  const [selection, select] = useState(initial);
  const [busy, pending] = useState(false);
  const [menu, menuAt] = useState<CueHit>();
  return { history, remember, selection, select, busy, pending, menu, menuAt };
}
type Props = EditorProps &
  ReturnType<typeof useMarkerSession> & {
    previewSource: (timing: SourceTiming) => void;
    previewGrid?: { rows: PhraseMarker[]; beat: number };
    cursor: ReturnType<typeof useCursor>;
    listenButton: ReturnType<typeof useMarkerAudition>["listenButton"];
    onChanged: () => void;
    samples: (SamplePad & { marker?: string })[];
    filter: MarkerFilter;
    filterBy: (filter: MarkerFilter) => void;
  };

const phraseKey = (at: number) => "phrase:" + at;
const time = (at: number) => clock(at, true);
const title = (s: string) => s[0].toUpperCase() + s.slice(1);
const options = kinds.map((k) => (
  <option key={k} value={k}>
    {title(k)}
  </option>
));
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
}: Props) {
  const [error, warn] = useState("");
  const [name, typeName] = useState("");
  const [removal, ask] = useState<Removal>();
  const [scope, setScope] = useState<MoveScope>("one");
  const [kind, choose] = useState<(typeof kinds)[number]>("intro");
  const open = useContext(OpenSampler);
  const list = useRef<HTMLDivElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const { at } = cursor;
  const cursorTime = time(at);
  const { length, rev } = d;
  const reviewed = useReviews();
  const { id } = song;
  const { rows: savedRows, edits } = useAnatomy(song, d, true);
  const { rows, beat } = previewGrid ?? {
    rows: savedRows,
    beat: (60 * HZ) / d.marks.bpm,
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
    const item = list.current?.querySelector<HTMLElement>(
      "[aria-expanded=true]",
    );
    item?.closest(".editorEntry")?.scrollIntoView({ block: "nearest" });
    if (card.current) card.current.scrollTop = 0;
  }, [selection]);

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
          : [...history.slice(-29), { change: previous, selection, filter }],
      );
      await onChanged();
      if (undo) {
        filterBy(undo.filter);
        select(undo.selection);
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
  async function create(put: Put, pad: number | null = null, follow = true) {
    await save(assignPad(song, put, pad));
    if (follow) {
      if (filter === "Phrases") filterBy("All");
      select("cue:" + put.key);
    }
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

  function cardAction(m: Marker, fixed: boolean, saved: Put[]) {
    const restoring = fixed && m.off === "hidden";
    return (
      <button
        className="bare"
        data-id={(fixed ? "visibility-" : "remove-") + m.key}
        data-agent-confirm={!restoring || undefined}
        onClick={() =>
          restoring
            ? edit(changeMarker(saved, { hidden: false }), "")
            : removeCue(m, "card")
        }
      >
        {restoring ? "Restore" : "Remove"}
      </button>
    );
  }

  function markerCard(m: Marker) {
    const saved = original(song, m);
    const fixed = m.imported && !isPlace(m);
    const shadowed = fixed && saved.some((p) => own.has(p.key));
    const rangeKey = rangeSource(saved, m);
    const remove = !m.off && actions.get(m);
    const previewMemory = previewGrid && m.imported && plainMemory(m);
    const jumpKey = isPlace(m) || previewMemory ? undefined : rangeKey;
    const moveTo = (frame: number) => {
      const puts = moveMarker(song, m, frame);
      edit(puts, "cue:" + puts[0].key);
    };
    const change = (fields: Parameters<typeof changeMarker>[1]) =>
      edit(changeMarker(saved, fields));
    function heading() {
      return (
        <>
          <MarkerName
            name={fixed ? label(m) : m.name}
            art={look(m)}
            save={
              fixed || readOnly
                ? undefined
                : (name) => save(changeMarker(saved, { name }))
            }
            close={() => select(undefined)}
          />
          {fixed && (
            <small>
              {readOnly ? "Shared" : "From " + origin(m)}
              {shadowed && " · A local marker uses this key"}
            </small>
          )}
        </>
      );
    }
    return (
      <>
        {heading()}
        <fieldset disabled={readOnly || shadowed || busy}>
          <Assignment
            song={song}
            pad={m.slot}
            memory={m.memory}
            changeMemory={
              !fixed
                ? (memory) => change({ memory })
                : remove
                  ? () => removeCue(m, "memory")
                  : undefined
            }
            assign={
              fixed ? undefined : (pad) => edit(assignPad(song, saved[0], pad))
            }
          />
          <MarkerRange
            marker={m}
            at={at}
            length={length}
            fixed={fixed}
            library={library}
            go={() => run(go(m.at, jumpKey))}
            move={() => moveTo(at)}
            setEnd={(end) => change({ end })}
          />
          {m.sourceAt != null && (
            <div className="markerRow originalMemory">
              <span>Original</span>
              <time>{time(m.sourceAt)}</time>
              {listenButton(m.sourceAt, origin(m))}
              <button
                data-id={"keep-original-" + m.key}
                data-hint="Keep the exact imported time as a local cue"
                onClick={() => moveTo(m.sourceAt!)}
              >
                Use original
              </button>
            </div>
          )}
          <NoteCard
            inline
            text={m.note ?? ""}
            save={({ text }) => save(changeMarker(saved, { note: text }))}
          />
          <CueStyle
            value={look(m)}
            place={isPlace(m)}
            hover={!!m.hover}
            apply={(art) => change({ art })}
            show={(hover) => change({ hover })}
          />
          <div className="markerActions">
            {sendCut(m.at, m.end, label(m), rangeKey)}
            {cardAction(m, fixed, saved)}
          </div>
        </fieldset>
      </>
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

  function phraseCard(p: PhraseMarker) {
    const name = phraseName(p);
    const finding =
      !readOnly && !previewing && reviewed.size
        ? reviewed.get(reviewKey(d, p))
        : undefined;
    const part = sectionAt(parts, p.at);
    const end = phraseEnd(p.at, part);
    const moved = shiftMarkers(draft, rows, index, at, length, scope);
    const memory = memories.has(p.at);
    const matching = all.filter((m) => !m.off && m.memory && m.at === p.at);
    const remove = matching.length === 1 && actions.get(matching[0]);
    const saveCue = (pad: number | null) =>
      run(create(newMarker(p.at, name + " cue", pad == null), pad));
    const anchor = () => {
      edit({
        ...draft,
        anchor: p.at,
        edits: p.origin === "manual" ? edits : reviseMarker(edits, p, p),
      });
    };
    return (
      <>
        <MarkerName
          name={name}
          pin={
            <PhrasePin
              phase={phrasePhase(p, parts)}
              manual={p.origin === "manual"}
            />
          }
          close={() => select(undefined)}
        />
        {finding && (
          <details data-agent-secret="" className="phraseFinding">
            <summary>Reviewed by Astra</summary>
            <small>{finding}</small>
          </details>
        )}
        {previewing && !phrases && (
          <small>Save or reset the grid to edit phrases.</small>
        )}
        <fieldset disabled={busy || fixedPhrases}>
          <label className="markerRow">
            Section
            <select
              value={part?.name.toLowerCase() ?? p.kind}
              onChange={(e) =>
                revise(p, {
                  at: p.at,
                  kind: e.target.value as PhraseMarker["kind"],
                  origin: "manual",
                })
              }
            >
              {options}
            </select>
            <small>{Number(((end - p.at) / beat / 4).toFixed(2))} bars</small>
          </label>
          <Assignment
            song={song}
            memory={!!memory}
            changeMemory={
              !memory
                ? () => saveCue(null)
                : remove
                  ? () => removeCue(matching[0], "memory")
                  : undefined
            }
            assign={saveCue}
          />
          <PhrasePosition
            p={p}
            end={end}
            library={library}
            go={() => run(go(p.at))}
            at={at}
            moved={moved}
            move={(change) => edit(change, phraseKey(at))}
            scope={scope}
            setScope={setScope}
          />
          {p.kind === "drop" && (
            <DropControls
              phrase={p}
              at={at}
              end={end}
              primary={draft.primary === p.at}
              removeBass={() => removePhrase(p, true)}
              revise={(next, primary) => revise(p, next, primary)}
            />
          )}
          <div className="markerActions">
            <button disabled={draft.anchor === p.at} onClick={anchor}>
              Recalculate from here
            </button>
            {draft.anchor != null && (
              <button onClick={() => edit({ ...draft, anchor: null })}>
                Clear anchor
              </button>
            )}
          </div>
          <div className="markerActions">
            {sendCut(p.at, end, name)}
            <button
              className="bare"
              data-agent-confirm
              onClick={() => removePhrase(p)}
            >
              Remove
            </button>
          </div>
        </fieldset>
      </>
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
            <Icon name={art.icon} />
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
    const memory = cues.some((m) => !m.off && m.memory);
    return (
      <div
        key={spot.time}
        className={"editorEntry" + (line ? " phraseRow" : "")}
        data-active={cursorTime === spot.time}
        data-frame={frame}
        data-bass={line?.bass}
      >
        <time>{spot.time}</time>
        <div className="markerChoices">
          {lines.map(phraseRow)}
          {cues.map(cueRow)}
          {pads.map(padRow)}
        </div>
        {name && frame < length && listenButton(frame, name)}
        {line && !fixedPhrases && !memory && (
          <button
            className="cueKeep"
            disabled={busy || memories.has(frame)}
            onClick={() =>
              run(create(newMarker(frame, name + " cue"), null, false))
            }
          >
            {memories.has(frame) ? "Saved" : "Save cue"}
          </button>
        )}
      </div>
    );
  }
  const phrases = filter === "Phrases";
  function addAtCursor() {
    if (phrases && previewing)
      return <small>Save or reset the grid to edit phrases.</small>;
    if (readOnly || (phrases && fixedPhrases))
      return <small>Shared markers are read-only</small>;
    if (phrases) {
      const occupied = rows.some(
        (p) => p.at <= at && at <= (p.bass_at ?? p.at),
      );
      return (
        <div className="markerActions">
          <select
            aria-label="Section to mark"
            value={kind}
            onChange={(e) => choose(e.target.value as typeof kind)}
          >
            {options}
          </select>
          <button
            className="primary"
            disabled={busy || occupied || !song.phrases}
            onClick={() => revise(undefined, { at, kind, origin: "manual" })}
          >
            Mark here
          </button>
          <button
            disabled={
              busy ||
              (!edits.length && draft.primary == null && draft.anchor == null)
            }
            onClick={() => edit(empty, "")}
          >
            Reset phrases
          </button>
        </div>
      );
    }
    const place = filter === "Notes" || memories.has(at);
    return (
      <form
        className="editorAdd"
        onSubmit={(e) => {
          e.preventDefault();
          const put = newMarker(
            cursor.following ? undefined : at,
            name,
            !place,
          );
          run(
            create(put).then(() => {
              typeName("");
              if (place) filterBy("Notes");
            }),
          );
        }}
      >
        <input
          aria-label="Cue name"
          data-agent-secret={place || undefined}
          placeholder="Name (optional)"
          maxLength={128}
          onKeyDown={(e) => e.stopPropagation()}
          onKeyUp={(e) => e.stopPropagation()}
          value={name}
          onChange={(e) => typeName(e.target.value)}
        />
        <button className="primary" data-id="store-cue" disabled={busy}>
          <Icon name="plus" />
          {place ? "Note here" : "Save here"}
        </button>
      </form>
    );
  }
  function selectedCard() {
    if (!current && !phrase) return null;
    return (
      <div
        ref={card}
        className="markerCard"
        key={selection}
        data-agent-secret={(current && isPlace(current)) || undefined}
      >
        {current ? markerCard(current) : phraseCard(phrase)}
      </div>
    );
  }
  return (
    <div className="cueList editorCues">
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
        {addAtCursor()}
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
          onClick={() => {
            if (undo) run(save(undo.change, undo));
          }}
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
        {selectedCard()}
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
