import { useContext, useLayoutEffect, useMemo, useRef, useState } from "react";
import { clock, HZ, send, type SamplePad, type PhraseMarker } from "./api";
import {
  kinds,
  reviseMarker,
  shiftMarkers,
  type MarkerDraft,
  type MoveScope,
} from "./anatomy-edits";
import { sectionAt, sections } from "./anatomy";
import { useAnatomy } from "./use-anatomy";
import { label, look, markers, type Marker } from "./markers";
import {
  assignPad,
  changeMarker,
  inverse,
  moveMarker,
  newMarker,
  original,
  type Put,
} from "./marker-edits";
import { cueColors } from "./cue-art";
import { Assignment, CueStyle, MarkerName } from "./cue-style";
import { MarkerRange, DropControls } from "./marker-controls";
import { NoteCard } from "./note-card";
import { OpenSampler } from "./sample-editor";
import { Icon } from "./icons";
import type { useCursor, EditorProps } from "./editor-wave";
import type { useMarkerAudition } from "./marker-audition";
import "./phrase-markers.css";

type Change = Put[] | MarkerDraft;
const filters = ["All", "Cues", "Notes", "Phrases"] as const;
export type MarkerFilter = (typeof filters)[number];
type Undo = { change: Change; selection?: string; filter: MarkerFilter };
export function useMarkerSession() {
  const [history, remember] = useState<Undo[]>([]);
  const [selection, select] = useState<string>();
  return { history, remember, selection, select };
}
type Props = EditorProps &
  ReturnType<typeof useMarkerSession> & {
    cursor: ReturnType<typeof useCursor>;
    listenButton: ReturnType<typeof useMarkerAudition>["listenButton"];
    onChanged: () => void;
    samples: (SamplePad & { marker?: string })[];
    filter: MarkerFilter;
    filterBy: (filter: MarkerFilter) => void;
  };

const phraseKey = (at: number) => "phrase:" + at;
const isPlace = (m: Marker) => m.slot == null && !m.memory;
const time = (at: number) => clock(at, true);
const title = (s: string) => s[0].toUpperCase() + s.slice(1);
const options = kinds.map((k) => (
  <option key={k} value={k}>
    {title(k)}
  </option>
));
const empty = { edits: [], primary: null, anchor: null };

function phraseDraft(
  song: EditorProps["song"],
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

function rangeSource(saved: Put[], m: Marker) {
  // The loop on a paired import can belong to the memory cue alone.
  return saved.find((p) => p.was?.end === m.end)?.key ?? m.key;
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
}: Props) {
  const [busy, pending] = useState(false);
  const [error, warn] = useState("");
  const [name, typeName] = useState("");
  const [scope, setScope] = useState<MoveScope>("one");
  const [kind, choose] = useState<(typeof kinds)[number]>("intro");
  const open = useContext(OpenSampler);
  const list = useRef<HTMLDivElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const { at } = cursor;
  const { length, rev } = d;
  const { id } = song;
  const { rows, edits } = useAnatomy(song, d, true);
  const beat = (60 * HZ) / d.marks.bpm;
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
    () => new Set(all.filter((m) => !m.off && m.memory).map((m) => m.at)),
    [all],
  );
  const markerKey = (m: Marker) =>
    (m.imported && own.has(m.key) ? "source:" : "cue:") + m.key;
  const current = all.find((m) => markerKey(m) === selection);
  const index = rows.findIndex((p) => phraseKey(p.at) === selection);
  const phrase = rows[index];
  const readOnly = "roomGrid" in song || !!song.remote;
  const origin = (m: Marker) =>
    readOnly ? "Shared" : (m.origin ?? "Rekordbox");
  const fixedPhrases = readOnly || !!song.phraseReadOnly;
  const draft = phraseDraft(song, edits, d.marks.drop);
  const sampler = samples.filter((s) => s.cut.source === id);
  const base = library
    ? { id, rev, library: true, from: d.marks }
    : { id, rev, side: i };

  useLayoutEffect(() => {
    const item = list.current?.querySelector<HTMLElement>(
      "[aria-expanded=true]",
    );
    if (item) item.scrollIntoView({ block: "nearest" });
    if (card.current) card.current.scrollTop = 0;
  }, [selection]);

  // Record the actual answer, including the desk's playhead and joined text.
  // A failed write leaves the history and current selection intact.
  async function save(change: Change, undo?: Undo) {
    if (busy) throw Error("An edit is still saving.");
    warn("");
    pending(true);
    try {
      let previous: Change;
      if (Array.isArray(change)) {
        const result = await send<Put[]>("cues", {
          ...base,
          action: "put",
          puts: change,
        });
        previous = inverse(result);
      } else {
        await send("cues", {
          ...base,
          action: "phrases",
          phrases: change.edits,
          primary_drop: change.primary,
          phrase_anchor: change.anchor,
        });
        previous = draft;
      }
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

  function markerCard(m: Marker) {
    const saved = original(song, m);
    const fixed = m.imported && !isPlace(m);
    const shadowed = fixed && saved.some((p) => own.has(p.key));
    const rangeKey = rangeSource(saved, m);
    const change = (fields: Parameters<typeof changeMarker>[1]) =>
      edit(changeMarker(saved, fields));
    function heading() {
      return (
        <>
          <MarkerName
            name={m.name}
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
            changeMemory={fixed ? undefined : (memory) => change({ memory })}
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
            go={() => run(go(m.at, isPlace(m) ? undefined : rangeKey))}
            move={() => {
              const puts = moveMarker(song, m, at);
              edit(puts, "cue:" + puts[0].key);
            }}
            setEnd={(end) => change({ end })}
          />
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
            {fixed ? (
              <button
                className="bare"
                data-id={"visibility-" + m.key}
                onClick={() => change({ hidden: m.off !== "hidden" })}
              >
                {m.off === "hidden" ? "Restore" : "Hide"}
              </button>
            ) : (
              <button
                className="bare"
                data-id={"remove-" + m.key}
                onClick={() => edit([{ ...saved[0], now: null }], "")}
              >
                Remove
              </button>
            )}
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
      {
        edits: reviseMarker(edits, row, next),
        primary: primary
          ? next!.at
          : row?.at === draft.primary && next?.kind !== "drop"
            ? null
            : draft.primary,
        anchor: !next && row?.at === draft.anchor ? null : draft.anchor,
      },
      next ? phraseKey(next.at) : "",
    );
  }

  function phraseEnd(at: number, part: ReturnType<typeof sectionAt>) {
    return Math.min(
      rows[index + 1]?.at ?? length,
      part?.lines.find((line) => line.at > at)?.at ?? part?.end ?? length,
    );
  }

  function phraseCard(p: PhraseMarker) {
    const name = phraseName(p);
    const part = sectionAt(parts, p.at);
    const end = phraseEnd(p.at, part);
    const moved = shiftMarkers(draft, rows, index, at, length, scope);
    const memory = memories.has(p.at);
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
        <MarkerName name={name} close={() => select(undefined)} />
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
            changeMemory={memory ? undefined : () => saveCue(null)}
            assign={saveCue}
          />
          <div className="markerRow">
            <span>Start</span>
            <time>{time(p.at)}</time>
            <button onClick={() => run(go(p.at))}>
              {library ? "Find" : "Go"}
            </button>
          </div>
          <div className="markerRow">
            <span>End</span>
            <time>{time(end)}</time>
            {(p.origin === "detected" || p.origin === "estimated") && (
              <small>Found by Selecta</small>
            )}
          </div>
          <div className="markerRow">
            <select
              aria-label="Move scope"
              value={scope}
              onChange={(e) => setScope(e.target.value as MoveScope)}
            >
              <option value="one">This marker</option>
              <option value="following">Following markers</option>
              <option value="all">Entire track</option>
            </select>
            <button
              disabled={!moved}
              onClick={() => {
                if (moved) {
                  edit(moved, phraseKey(at));
                  setScope("one");
                }
              }}
            >
              Move here
            </button>
          </div>
          {at !== p.at && !moved && (
            <small>Move would cross another marker or the track edge.</small>
          )}
          {p.kind === "drop" && (
            <DropControls
              phrase={p}
              at={at}
              end={end}
              primary={draft.primary === p.at}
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
            <button className="bare" onClick={() => revise(p)}>
              Remove
            </button>
          </div>
        </fieldset>
      </>
    );
  }

  function cueRow(m: Marker) {
    const key = markerKey(m);
    const info = [
      m.memory && "Memory cue",
      m.slot != null && "Pad " + (m.slot + 1),
      isPlace(m) && "Note",
      m.end != null && "to " + time(m.end),
      m.imported && origin(m),
      m.off === "hidden" ? "hidden" : m.off && "local cue on pad",
      m.note,
    ]
      .filter(Boolean)
      .join(" · ");
    const art = look(m);
    return (
      <div
        key={key}
        data-cue={m.key}
        data-agent-secret={isPlace(m) || undefined}
        className={"editorEntry" + (m.off === "hidden" ? " mutedCue" : "")}
        data-active={at === m.at}
      >
        <button
          className="bare editorShow"
          aria-label={label(m) + " at " + time(m.at)}
          data-id={
            (key.startsWith("source:") ? "show-import-" : "show-") + m.key
          }
          onClick={() => show(key, m.at, m.end)}
          aria-expanded={selection === key}
        >
          <i style={{ color: cueColors[art.ink] }}>
            <Icon name={art.icon} />
          </i>
          <time>{time(m.at)}</time>
          <span className="editorName">
            <strong>{label(m)}</strong>
            <small data-agent-secret={m.note ? true : undefined}>{info}</small>
          </span>
        </button>
        {m.at < length && listenButton(m.at, label(m))}
      </div>
    );
  }
  function phraseRow(p: PhraseMarker, bass = false) {
    const frame = bass ? p.bass_at! : p.at;
    const saved = memories.has(frame);
    const name = bass ? "Bass" : phraseName(p);
    const key = phraseKey(p.at);
    return (
      <div
        key={key + (bass ? ":bass" : "")}
        data-frame={frame}
        data-active={frame === at}
        data-bass={bass}
        data-drop={p.kind === "drop"}
        className="editorEntry phraseRow"
      >
        <button
          className="bare editorShow"
          aria-expanded={selection === key && !bass}
          onClick={() => show(key, frame)}
        >
          <i className="phraseDiamond" />
          <time>{time(frame)}</time>
          <span className="editorName">
            <strong>{name}</strong>
            <small>
              {bass
                ? Number(((frame - p.at) / beat).toFixed(2)) + " beats later"
                : p.at === draft.anchor
                  ? "Anchor"
                  : p.at === song.primary_drop
                    ? "Primary"
                    : ""}
            </small>
          </span>
        </button>
        {listenButton(frame, name)}
        {!fixedPhrases && (
          <button
            className="cueKeep"
            disabled={busy || saved}
            onClick={() =>
              run(create(newMarker(frame, name + " cue"), null, false))
            }
          >
            {saved ? "Saved" : "Save cue"}
          </button>
        )}
      </div>
    );
  }
  const entries = [
    ...all
      .filter(
        (m) =>
          filter === "All" ||
          (filter === "Cues" && !isPlace(m)) ||
          (filter === "Notes" && (isPlace(m) || m.note)),
      )
      .map((m) => ({ at: m.at, row: cueRow(m) })),
    ...(filter === "All" || filter === "Phrases"
      ? rows.flatMap((p) => [
          { at: p.at, row: phraseRow(p) },
          ...(p.bass_at == null
            ? []
            : [{ at: p.bass_at, row: phraseRow(p, true) }]),
        ])
      : []),
    ...(filter === "All"
      ? sampler.map((pad) => ({
          at: pad.cut.start,
          row: (
            <div key={"pad:" + pad.index} className="editorEntry">
              <button
                className="bare editorShow"
                onClick={() => cursor.move(pad.cut.start, pad.cut.end)}
              >
                <Icon name="pads" />
                <time>{time(pad.cut.start)}</time>
                <span className="editorName">
                  <strong>Sampler {pad.index + 1}</strong>
                  <small>to {time(pad.cut.end)}</small>
                </span>
              </button>
              <button
                disabled={!open}
                onClick={() => open?.({ pad: pad.index })}
              >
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
          ),
        }))
      : []),
  ].sort((a, b) => a.at - b.at);
  const undo = history.at(-1);
  const phrases = filter === "Phrases";
  function addAtCursor() {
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
              data-id={f === "Phrases" ? "phrase-markers" : undefined}
              data-agent={
                !library && f === "Phrases"
                  ? "deck." + (i + 1) + ".phrases"
                  : undefined
              }
              onClick={() => chooseFilter(f)}
            >
              {f}
            </button>
          ))}
        </div>
        {addAtCursor()}
        <button
          disabled={!undo || busy || readOnly}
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
      {phrases && song.phrase_review?.length ? (
        <div className="markerActions">
          {song.phrase_review.map((p, j) => (
            <button key={j} onClick={() => cursor.move(p.at)}>
              Review {time(p.at)}
            </button>
          ))}
        </div>
      ) : null}
      <div className="markerBody">
        <div className="editorEntries phraseEntries" ref={list}>
          {entries.length ? (
            entries.map((e) => e.row)
          ) : (
            <div className="editorEmpty" role="status">
              {phrases && !song.phrases
                ? "Loading phrase markers..."
                : "No markers here yet."}
            </div>
          )}
        </div>
        {selectedCard()}
      </div>
    </div>
  );
}
