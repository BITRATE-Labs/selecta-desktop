import { gridHint } from "./room-cues";
import { useDeckPresentation } from "./deck-presentation";
import { useVisibleSides } from "./deck-count";
import { startRowDrag } from "./row-drag";
import { jogLayer } from "./deck-order";
import { roomInterruption } from "./room-control";
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  suggestedMarks,
  gridBrowse,
  gridReview,
  gridChoices,
  reviews,
  type GridChoice,
} from "./grid-review";
import {
  send,
  complain,
  issue,
  listening,
  type Deck,
  type Side,
  type Snapshot,
  type Song,
  act,
  slide,
  blank,
  bpm,
  clock,
  HZ,
  letter,
  waveDeck,
  cssSide,
  hotkey,
  mayUse,
} from "./api";
import { type Layout, type Update } from "./layout";
import { ChannelMeter, Fader } from "./widgets";
import { Icon } from "./icons";
import { changeScale } from "./visible-audio";
import { TimingTools } from "./deck-tools";
import { MarkJumps, TransportSnap } from "./mark-call";
import { hint } from "./deck-hints";
import { Wave } from "./waves";
import { PerformancePads } from "./pads";
import { phaseAt, displayKey, keyHint, tempo, keyboardNotes } from "./music";
import { CueButton } from "./mixer";
import { TrackParts } from "./track-parts";
import { external } from "./api";
import { PassDeck } from "./pass-deck";
import { DeckSilence } from "./deck-silence";
import { hasFiles } from "./explorer";
import { acceptsTrack, grabTrack, musicType } from "./track-drag";
import { Cover } from "./cover";

const tempoRanges = [6, 10, 12, 16, 100];
export function loadError(s: Snapshot, i: Side) {
  const d = s.view.board.decks[i],
    note = s.room?.loading_error[i];
  return note && note[0] === d.id && note[1] === d.rev ? note[2] : undefined;
}
export function owned(s: Snapshot, i: Side) {
  const d = s.view.board.decks[i];
  return !s.review && mayUse(d, s);
}
export function Zoom({
  layout,
  patch,
  maximum,
}: {
  layout: Layout;
  patch: Update;
  maximum: number;
}) {
  return (
    <div className="zoom" role="group" aria-label="Waveform zoom">
      <Icon name="waves" size={16} />
      <button
        data-id="zoom-out"
        aria-label="Zoom out"
        disabled={layout.zoom >= maximum}
        onClick={() => patch({ zoom: changeScale(layout.zoom, true, maximum) })}
      >
        <Icon name="minus" size={14} />
      </button>
      <span data-hint="Beats visible" className="zoomCount">
        {layout.zoom}
      </span>
      <button
        data-id="zoom-in"
        aria-label="Zoom in"
        disabled={layout.zoom === 4}
        onClick={() =>
          patch({ zoom: changeScale(layout.zoom, false, maximum) })
        }
      >
        <Icon name="plus" size={14} />
      </button>
    </div>
  );
}
function DropDistance({ d, drop }: { d: Deck; drop: number }) {
  const m = { ...d.marks, drop };
  const distance = m.drop - d.pos,
    loop = d.loop_out > d.loop_in;
  const delta =
    (distance +
      (distance < 0 && m.drop >= d.loop_in && loop
        ? d.loop_out - d.loop_in
        : 0)) /
    ((4 * 60 * HZ) / m.bpm);
  const text =
    loop && m.drop >= d.loop_out
      ? "Loop"
      : Math.abs(delta) < 0.025
        ? "DROP"
        : (delta < 0 ? "+" : "") +
          Math.ceil(Math.abs(delta) - 0.00001) +
          (Math.ceil(Math.abs(delta) - 0.00001) === 1 ? " bar" : " bars");
  return (
    <span
      className="distance"
      data-hint={delta < 0 ? "Bars past the drop" : "Bars to the drop"}
    >
      <Icon name="drop" size={12} />
      {text}
    </span>
  );
}
export function Strip({
  s,
  i,
  song,
  songs,
  edit,
  cue,
  layout,
  stacked,
  load,
  trackActions,
  dropFiles,
  quant,
  setQuant,
  canLoad,
  replacement,
  jumps,
  settings,
  cues,
}: {
  s: Snapshot;
  i: Side;
  song?: Song;
  songs: (Song | undefined)[];
  edit: () => void;
  cue: (i: Side) => void;
  layout: Layout;
  stacked: boolean;
  load: (i: Side, id?: string, align?: boolean) => void;
  trackActions: (song: Song, at: { x: number; y: number }) => void;
  dropFiles: (
    i: Side,
    data: DataTransfer,
    available: boolean,
    align: boolean,
  ) => void;
  quant: boolean;
  setQuant: () => void;
  canLoad: boolean;
  replacement?: {
    title: string;
    cancel: () => void;
    confirm: (mute: boolean) => void;
  };
  jumps: number[];
  settings: (page: number) => void;
  cues: () => void;
}) {
  const [bars, setBars] = useState(4),
    [jump, selectJump] = useState(8),
    [over, highlight] = useState(false);
  const sides = useVisibleSides();
  const presentation = useDeckPresentation(i);
  const pressedControl = useRef(false);
  const jog = jogLayer(i, s.pads.layer, !!s.review);
  const b = s.view.board,
    d = b.decks[i],
    room = s.room;
  const primaryDrop =
    song?.phrases === undefined
      ? d.marks.drop > 0
        ? d.marks.drop
        : null
      : song.primary_drop;
  const name = letter(i),
    transfer = room?.group?.decks[i],
    wave = waveDeck(d, transfer),
    waiting = transfer?.id === d.id && transfer.waiting,
    ready = !!d.length,
    shift = d.key_pad ? keyboardNotes[d.key_pad - 1] : d.key_shift,
    empty = d.id === blank,
    mine = owned(s, i),
    locked = !!room && room.role !== "solo" && !mayUse(d, s),
    following = d.sync && d.leader !== i,
    interruption = roomInterruption(room),
    running = d.playing && !interruption,
    readOnly = !ready || !mine || !!s.checking?.[i] || !!interruption;
  const localGrid =
    !readOnly &&
    !s.review &&
    song?.id === d.id &&
    !song.remote &&
    !song.unavailable &&
    !("roomGrid" in song) &&
    (!transfer || transfer.cue_source === room?.role) &&
    song.analysis &&
    (d.has_grid || song.onGrid || song.tagged)
      ? song
      : undefined;
  const { grid, bpm: gridTempo, bar_offset, phrase_offset } = d.marks;
  const comparison = useMemo(
    () =>
      localGrid &&
      gridReview(
        localGrid,
        { grid, bpm: gridTempo, bar_offset, phrase_offset },
        HZ,
      ),
    [localGrid, grid, gridTempo, bar_offset, phrase_offset],
  );
  useSyncExternalStore(reviews.subscribe, reviews.snapshot);
  const pendingGrid =
    comparison && !reviews.kept(d.id, comparison) ? comparison : undefined;
  useEffect(() => {
    if (!localGrid) return;
    if (!comparison) reviews.clear(d.id);
    else reviews.record(d.id, comparison);
  }, [comparison, localGrid, d.id]);
  const forecast = s.plan?.decks[i],
    pending =
      forecast && forecast.id === d.id && forecast.playing !== d.playing;
  const loop = d.loop_out > d.loop_in;
  const error = loadError(s, i);
  const go = (op: string, v = 0) =>
    act(i, d, op, v, quant && ["play", "pause"].includes(op));
  const phase = phaseAt(d.pos, d.marks.grid, d.marks.bpm);
  const held = d.holding;
  const ejectBlocked =
    !mine ||
    !!s.checking?.[i] ||
    held ||
    !!d.jog?.touch ||
    !!d.jog?.frames ||
    !!pending;
  const [ejectTarget, askEject] = useState<string>();
  const ejectKey =
    !empty &&
    room?.role === "solo" &&
    !s.review &&
    !replacement &&
    !ejectBlocked &&
    d.playing &&
    !s.deck_settings.live_eject
      ? i + ":" + d.id + ":" + d.rev
      : undefined;
  useEffect(() => {
    askEject(undefined);
  }, [ejectKey]);
  const stopCue = () => go("cue_off");
  const noWave = stacked || !layout.detail;
  const showGridReview = pendingGrid && !reviews.deferred(d.id, pendingGrid);
  const [applyingGrid, setApplyingGrid] = useState(false);
  const gridNotice = useRef<HTMLDivElement>(null);
  const [gridChoice, highlightGrid] = useState<GridChoice>(gridChoices[0]);
  const noticeKey = showGridReview ? pendingGrid.key : undefined;
  useLayoutEffect(() => {
    const node = gridNotice.current;
    if (!node || !noticeKey) return;
    return gridBrowse.register(
      i,
      d.id,
      () =>
        node.isConnected &&
        node.getClientRects().length > 0 &&
        !node.closest("[inert]"),
      (choice) =>
        node
          .querySelector<HTMLButtonElement>(`button[data-choice="${choice}"]`)
          ?.click(),
      highlightGrid,
    );
  }, [i, d.id, noticeKey]);
  const which = cssSide(i);
  const jumpsByTime = layout.markPosition === "time";
  const draggableSong =
    !empty && song && song.id === d.id && !song.remote && !song.unavailable
      ? song
      : undefined;
  const marks =
    layout.marks && ready ? (
      <MarkJumps
        snapInTransport={layout.transport === "snap"}
        i={i}
        s={s}
        songs={songs}
        disabled={readOnly}
      />
    ) : null;
  return (
    <section
      className={"deck " + which + (over && canLoad && !locked ? " over" : "")}
      data-locked={locked || undefined}
      data-point={"deck" + i}
      aria-label={"Deck " + name + (locked ? ", locked" : "")}
      onDragOver={(e) => {
        if (locked) {
          e.dataTransfer.dropEffect = "none";
          // The window file importer clears its drop indicator on a
          // claimed event. A library drag instead needs a rejected event.
          if (hasFiles(e.dataTransfer)) e.preventDefault();
          return;
        }
        // Take the drop even when the deck is busy, so it can say why.
        if (
          hasFiles(e.dataTransfer) ? canLoad : acceptsTrack(e.dataTransfer, i)
        ) {
          e.preventDefault();
          e.dataTransfer.dropEffect = "copy";
          highlight(true);
        }
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null))
          highlight(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        highlight(false);
        if (locked) return;
        if (hasFiles(e.dataTransfer))
          dropFiles(i, e.dataTransfer, canLoad, !e.altKey);
        else if (acceptsTrack(e.dataTransfer, i))
          load(i, e.dataTransfer.getData(musicType), !e.altKey);
      }}
    >
      <div className="deckBody">
        {ejectTarget && ejectTarget === ejectKey && (
          <div
            className="liveReplace liveEject"
            role="group"
            aria-label={"Eject deck " + name}
            onBlur={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget))
                askEject(undefined);
            }}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.stopPropagation();
                askEject(undefined);
              }
            }}
          >
            <strong>{song?.title ?? "Deck " + name}</strong>
            <div>
              <button
                autoFocus
                data-id={"cancel-eject-" + i}
                onClick={() => askEject(undefined)}
              >
                Cancel
              </button>
              <button
                className="primary"
                data-id={"confirm-eject-" + i}
                onClick={() => {
                  askEject(undefined);
                  void issue("control", {
                    change: {
                      op: "unload",
                      side: i,
                      id: d.id,
                      rev: d.rev,
                      replace_before: d.rev,
                      value: 1,
                    },
                  });
                }}
              >
                Stop &amp; eject {name}
              </button>
            </div>
          </div>
        )}
        {replacement && !locked && (
          <div
            className="liveReplace"
            role="group"
            aria-label={"Replace track on deck " + name}
          >
            <strong data-hint={replacement.title}>{replacement.title}</strong>
            <div>
              <button
                className="primary"
                data-id={"replace-live-" + i}
                data-hint="Stop this track and load the next one paused. Keep the fader level."
                onClick={() => replacement.confirm(false)}
              >
                Load
              </button>
              <button
                data-id={"mute-load-" + i}
                data-hint="Lower the fader to zero and load paused"
                onClick={() => replacement.confirm(true)}
              >
                Mute &amp; load
              </button>
              <button aria-label="Cancel load" onClick={replacement.cancel}>
                <Icon name="close" size={16} />
              </button>
            </div>
          </div>
        )}
        <div
          className="deckHead"
          data-jog={jog}
          draggable={!locked && !!draggableSong}
          onPointerDownCapture={(e) => {
            pressedControl.current = !!(e.target as Element).closest(
              'button, input, select, a, [role="button"], [role="menu"]',
            );
          }}
          onPointerDown={(e) => {
            if (!locked && draggableSong && !pressedControl.current)
              startRowDrag(e.nativeEvent, e.currentTarget, (data) =>
                grabTrack(data, draggableSong, { deck: i }),
              );
          }}
          onDragStart={(e) => {
            if (locked || !draggableSong || pressedControl.current) {
              e.preventDefault();
              return;
            }
            grabTrack(e.dataTransfer, draggableSong, { deck: i });
          }}
        >
          <button
            type="button"
            data-id={"clone-" + i}
            disabled={
              !ready ||
              locked ||
              !!s.review ||
              !!listening(s) ||
              external(s.audio, i) ||
              !!s.checking?.[i]
            }
            popoverTarget={"clone-to-" + i}
            aria-label={
              "Clone deck " +
              name +
              (jog
                ? jog === "L"
                  ? ", left jog selected"
                  : ", right jog selected"
                : "")
            }
            onClick={(e) => {
              const menu = document.getElementById("clone-to-" + i)!;
              const b = e.currentTarget.getBoundingClientRect();
              menu.style.left =
                Math.max(4, Math.min(innerWidth - 236, b.left)) + "px";
              menu.style.top = Math.min(innerHeight - 114, b.bottom + 4) + "px";
            }}
            className={
              "deckNo" +
              (jog ? " activeLayer" : "") +
              (s.pads.layer_key[i & 1] ? " switchingLayer" : "")
            }
            data-hint={
              jog
                ? (jog === "L" ? "Left jog · " : "Right jog · ") +
                  (s.pads.bend_only[i] ? "Pitch bend only" : "Vinyl touch")
                : "Clone deck " + name
            }
          >
            {jog && <span aria-hidden="true">{jog}</span>}
            {name}
          </button>
          <div
            className="cloneDeck"
            id={"clone-to-" + i}
            popover="auto"
            role="group"
            aria-label={"Clone deck " + name + " to"}
          >
            <strong>Clone deck {name} to</strong>
            <div>
              {sides
                .filter((j) => j !== i)
                .map((j) => {
                  const other = b.decks[j],
                    plan = s.plan?.decks[j];
                  const blocked =
                    locked ||
                    listening(s) ||
                    other.playing ||
                    plan?.playing ||
                    other.holding ||
                    other.offered ||
                    other.jog?.touch ||
                    other.jog?.reverse ||
                    s.checking?.[j] ||
                    s.copying?.[j] ||
                    external(s.audio, j) ||
                    (!other.length && other.id !== blank) ||
                    !mayUse(other, s) ||
                    b.decks.some((x, k) => k !== j && x.sync && x.leader === j);
                  return (
                    <button
                      type="button"
                      key={j}
                      disabled={!!blocked}
                      className={cssSide(j)}
                      data-id={"clone-" + i + "-to-" + j}
                      aria-label={"Clone to deck " + letter(j)}
                      onClick={(e) => {
                        e.currentTarget
                          .closest<HTMLElement>(".cloneDeck")
                          ?.hidePopover();
                        void issue("control", {
                          change: {
                            side: i,
                            op: "copy_deck",
                            value: 0,
                            id: d.id,
                            rev: d.rev,
                            ...(j === (i ^ 1) ? {} : { destination: j }),
                            partner: { id: other.id, rev: other.rev },
                          },
                        });
                      }}
                    >
                      {letter(j)}
                    </button>
                  );
                })}
            </div>
          </div>
          {ready && draggableSong && <Cover key={d.id} id={d.id} />}
          <div
            className="trackInfo"
            onContextMenu={
              song && !empty
                ? (e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    trackActions(song, { x: e.clientX, y: e.clientY });
                  }
                : undefined
            }
            data-midi={cssSide(i) + ".load"}
          >
            {empty ? (
              canLoad && !locked ? (
                <button
                  type="button"
                  className="bare emptyLoad"
                  aria-label={"Load selection on deck " + name}
                  data-hint={"Drop a track or press " + name}
                  onClick={() => load(i)}
                >
                  <Icon name="plus" size={14} /> Load track
                </button>
              ) : (
                <span className="vacant">Empty deck</span>
              )
            ) : (
              <>
                <h2>
                  {song?.title ||
                    (room?.group ? "Preparing track…" : "Edit missing")}
                </h2>
                {(ready || song) && (
                  <div>
                    <span>{song?.artist || "Unknown artist"}</span>
                    <b {...keyHint(song?.key || "", layout.camelot, shift)}>
                      {displayKey(song?.key || "", layout.camelot, shift) ||
                        "–"}
                    </b>
                    {d.marks.bpm > 0 && (
                      <span
                        className="originalBpm"
                        data-hint="Original tempo before sync and pitch adjustments"
                      >
                        {tempo(d.marks.bpm)} BPM
                      </span>
                    )}
                    {song?.meta?.Comments?.trim() && (
                      <span className="comment" data-hint-clip>
                        {song.meta.Comments}
                      </span>
                    )}
                  </div>
                )}
              </>
            )}
          </div>
          {!empty && d.owner === room?.role && !s.review && (
            <button
              className="gridEdit bare eject"
              data-id={"eject" + i}
              disabled={ejectBlocked || (room?.role !== "solo" && d.playing)}
              aria-label={"Eject deck " + name}
              {...hint(
                "Eject track",
                ejectKey
                  ? "Confirm before stopping this track."
                  : "Clear deck " + name + " and keep the mixer settings.",
              )}
              onClick={() =>
                ejectKey
                  ? askEject(ejectKey)
                  : go(
                      "unload",
                      d.playing && s.deck_settings.live_eject ? 1 : 0,
                    )
              }
            >
              <Icon name="eject" size={17} />
            </button>
          )}
          <div
            className={"tempo" + (ready ? "" : " unset")}
            data-hint={ready ? gridHint(song, d.has_grid) : undefined}
          >
            {ready ? (
              <strong>{tempo(bpm(b, i))}</strong>
            ) : (
              <i aria-hidden="true" />
            )}
            <small>BPM</small>
          </div>
          {(layout.parts ||
            (i < 4 && s.pads.dual[i & 1]) ||
            d.part_eq ||
            d.parts != null) && <TrackParts s={s} i={i} readOnly={readOnly} />}
          <button
            className="gridEdit bare gridLabel"
            aria-label={"Grid, cues and loops on deck " + name}
            data-review={pendingGrid ? true : undefined}
            data-hint={
              pendingGrid
                ? "Compare grids · Selecta: " + pendingGrid.detail
                : "Edit beatgrid, cues, loops and phrase markers"
            }
            disabled={readOnly || !!song?.remote}
            data-id={"edit" + i}
            data-agent={"deck." + (i + 1) + ".grid"}
            onClick={edit}
          >
            <Icon name="mark" size={15} /> Grid
          </button>
        </div>
        <div
          className={
            "timingLine" +
            (empty &&
            !error &&
            !s.checking?.[i] &&
            !s.copying?.[i] &&
            !external(s.audio, i)
              ? " vacant"
              : "")
          }
        >
          <span
            className={"trackStatus " + (running ? "running" : "")}
            data-hint={ready ? interruption : undefined}
          >
            {ready && interruption
              ? interruption === "Reconnecting"
                ? "Wait"
                : "Off"
              : external(s.audio, i)
                ? s.audio.local.line[i]
                  ? "Line"
                  : "Phono"
                : s.checking?.[i] || s.copying?.[i]
                  ? "Wait"
                  : error
                    ? "Reload"
                    : waiting
                      ? "Wait"
                      : held
                        ? "Cue"
                        : d.playing
                          ? bpm(b, i) === 0
                            ? "Stop"
                            : "Play"
                          : ready
                            ? d.pos >= d.length
                              ? "End"
                              : "Ready"
                            : empty
                              ? "Empty"
                              : "Wait"}
          </span>
          {ready && layout.times !== "remaining" && <time>{clock(d.pos)}</time>}
          {ready && layout.times !== "elapsed" && (
            <time className="remaining">−{clock(d.length - d.pos)}</time>
          )}
          {jumpsByTime && marks}
          <span className="grow" />
          <DeckSilence s={s} i={i} />
          {layout.dropCount && ready && primaryDrop != null && (
            <DropDistance d={d} drop={primaryDrop} />
          )}
          {ready && (
            <div
              className="phase"
              data-beat={phase.beat}
              aria-label={
                "Bar " + phase.bar + " · beat " + phase.beat + " of 4"
              }
            >
              <span>Beat {phase.beat}</span>
              {[1, 2, 3, 4].map((n) => (
                <i key={n} className={n === phase.beat ? "hit" : ""} />
              ))}
            </div>
          )}
          {room && room.role !== "solo" && (
            <PassDeck key={d.id + "." + d.rev} i={i} room={room} d={d} />
          )}
          {!layout.mixer && (
            <div className="external">
              <ChannelMeter horizontal s={s} i={i} />
              <CueButton s={s} i={i} cue={cue} />
            </div>
          )}
        </div>
        <div className={showGridReview ? "gridReviewWaves" : "deckWaves"}>
          {!noWave && (
            <Wave
              board={b}
              songs={songs}
              key={d.id + "detail"}
              preparing={waiting && !transfer?.pages}
              d={wave}
              song={song}
              i={i}
              view={layout}
              readonly={!mine}
              error={error}
              load={canLoad && !locked ? () => load(i) : undefined}
            />
          )}
          {layout.overview && (
            <Wave
              board={b}
              songs={songs}
              key={d.id + "all"}
              preparing={waiting && !transfer?.pages}
              d={wave}
              song={song}
              i={i}
              view={layout}
              overview
              stems={s.stems?.decks[i]}
              transfer={transfer}
              role={room?.role}
              readonly={!mine}
            />
          )}
          {showGridReview && (
            <div
              ref={gridNotice}
              className="gridNotice"
              data-choice={gridChoice}
              role="group"
              aria-label={"Beatgrid review on deck " + name}
            >
              <span
                data-hint={
                  (pendingGrid.source ?? gridHint(localGrid)) +
                  " · " +
                  pendingGrid.detail
                }
              >
                {pendingGrid.source ? "Tag " : ""}
                {pendingGrid.label}
              </span>
              <button
                className="bare"
                data-choice="accept"
                data-id={"accept-grid-" + i}
                disabled={applyingGrid}
                data-hint={
                  "Use Selecta’s grid · " +
                  pendingGrid.detail +
                  " · Keep cue and manual marker times"
                }
                onClick={() => {
                  if (!localGrid?.analysis || applyingGrid) return;
                  setApplyingGrid(true);
                  const id = d.id;
                  void send("edit", {
                    side: i,
                    id,
                    rev: d.rev,
                    marks: suggestedMarks(d.marks, localGrid.analysis),
                    gridSet: true,
                  })
                    .then(() => reviews.clear(id))
                    .catch(complain)
                    .finally(() => setApplyingGrid(false));
                }}
              >
                Use Selecta
              </button>
              <button
                className="bare"
                data-choice="compare"
                data-id={"compare-grid-" + i}
                onClick={edit}
                data-hint={"Compare grids · Selecta: " + pendingGrid.detail}
              >
                Compare
              </button>
              <button
                className="bare"
                data-choice="later"
                data-hint="Review later in Library filters"
                onClick={() => reviews.defer(d.id, pendingGrid)}
              >
                Later
              </button>
              <button
                className="bare"
                data-choice="keep"
                data-hint="Keep the current timing for this track"
                onClick={() => reviews.keep(d.id, pendingGrid)}
              >
                {d.has_grid || song?.onGrid ? "Keep grid" : "Keep BPM"}
              </button>
            </div>
          )}
        </div>
        {error && noWave && <small className="bad warning">{error}</small>}
        <div
          inert={locked}
          className={
            "instruments " +
            (noWave ? "fills" : "") +
            (layout.pads ? " withBank" : "") +
            (jumpsByTime ? " byTime" : " byPads")
          }
        >
          {layout.pads && (
            <PerformancePads
              s={s}
              i={i}
              song={song}
              jumps={jumps}
              settings={settings}
              cues={cues}
            />
          )}
          {!jumpsByTime && marks}
          {(layout.loop || layout.jump) && (
            <div className="loopPads">
              {layout.loop && (
                <div className="joined" data-hint="Loop length in bars">
                  <button
                    disabled={readOnly}
                    className={loop ? "on" : ""}
                    onClick={() => go("toggle_loop", bars)}
                    data-midi={cssSide(i) + ".loop"}
                    aria-label={"Loop " + name}
                    aria-pressed={loop}
                  >
                    <Icon name="loop" />
                    <span>{loop ? "Exit" : "Loop"}</span>
                  </button>
                  <select
                    disabled={readOnly}
                    value={bars}
                    aria-label={"Loop bars " + name}
                    onChange={(e) => {
                      const n = +e.target.value;
                      setBars(n);
                      if (loop) go("loop", n);
                    }}
                  >
                    {[1, 2, 4, 8, 16].map((n) => (
                      <option value={n} key={n}>
                        {n} {n === 1 ? "bar" : "bars"}
                      </option>
                    ))}
                  </select>
                </div>
              )}
              {layout.jump && (
                <div className="joined jump" data-hint="Jump by bars">
                  <button
                    disabled={readOnly}
                    data-midi={cssSide(i) + ".back"}
                    aria-label={"Jump back " + jump + " bars"}
                    onClick={() => go("jump", -jump)}
                  >
                    <Icon name="jump" reverse />
                  </button>
                  <select
                    disabled={readOnly}
                    aria-label={"Jump bars " + name}
                    value={jump}
                    onChange={(e) => selectJump(+e.target.value)}
                  >
                    {[1, 2, 4, 8, 16, 32].map((n) => (
                      <option key={n} value={n}>
                        {n} {n === 1 ? "bar" : "bars"}
                      </option>
                    ))}
                  </select>
                  <button
                    disabled={readOnly}
                    data-midi={cssSide(i) + ".ahead"}
                    aria-label={"Jump forward " + jump + " bars"}
                    onClick={() => go("jump", jump)}
                  >
                    <Icon name="jump" />
                  </button>
                </div>
              )}
            </div>
          )}
          <div className="transport" data-transport={layout.transport}>
            {layout.transport === "snap" && (
              <TransportSnap
                i={i}
                s={s}
                songs={songs}
                disabled={readOnly || !ready}
              />
            )}
            <button
              data-midi={cssSide(i) + ".hold"}
              hidden={
                layout.transport === "minimal" || layout.transport === "snap"
              }
              className={"playRing hold " + (held ? "lit" : "")}
              aria-label={"Hold Cue " + name}
              {...hint(
                "Hold Cue · " + hotkey(i, "S", "K"),
                d.playing && !d.holding
                  ? "Pause to listen from the saved cue."
                  : "Release to return to the cue.",
              )}
              disabled={readOnly || (d.playing && !d.holding)}
              onPointerDown={(e) => {
                if (readOnly || e.button !== 0) return;
                e.currentTarget.setPointerCapture(e.pointerId);
                go("cue_on");
              }}
              onPointerUp={stopCue}
              onPointerCancel={stopCue}
              onLostPointerCapture={(e) => {
                if (d.holding && e.buttons) stopCue();
              }}
              onKeyDown={(e) => {
                if ([" ", "Enter"].includes(e.key) && !e.repeat) go("cue_on");
              }}
              onKeyUp={(e) => {
                if ([" ", "Enter"].includes(e.key)) stopCue();
              }}
              onBlur={() => {
                if (d.holding) stopCue();
              }}
            >
              Cue{layout.keys && <kbd>{hotkey(i, "S", "K")}</kbd>}
            </button>
            <button
              data-midi={cssSide(i) + ".play"}
              data-id={"play" + i}
              className={"playRing play " + (running ? "lit" : "")}
              data-hint={
                interruption ??
                (d.playing ? "Pause" : "Play") +
                  " " +
                  name +
                  " · " +
                  hotkey(i, "A", "L")
              }
              aria-label={
                (interruption ?? (d.playing ? "Pause" : "Play")) + " " + name
              }
              disabled={readOnly || pending}
              onPointerDown={(event) => {
                if (
                  !readOnly &&
                  !pending &&
                  event.isPrimary &&
                  event.button === 0
                )
                  go(d.playing ? "pause" : "play");
              }}
              onClick={(event) => {
                // Keyboard and accessible activation have no preceding pointer press.
                if (!readOnly && !pending && event.detail === 0)
                  go(d.playing ? "pause" : "play");
              }}
            >
              <Icon
                name={interruption ? "clock" : running ? "pause" : "play"}
                fill={!interruption}
                size={24}
              />
              <span className="sr">
                {interruption ?? (running ? "Pause" : "Play")}
              </span>
              {layout.keys && <kbd>{hotkey(i, "A", "L")}</kbd>}
            </button>
          </div>
          <TimingTools
            s={s}
            i={i}
            songs={songs}
            disabled={readOnly}
            layout={layout}
            quant={quant}
            setQuant={setQuant}
          />
        </div>
      </div>
      {(presentation ? presentation === "full" : layout.pitch) && (
        <div className="tempoRail">
          <select
            disabled={readOnly}
            data-midi={cssSide(i) + ".range"}
            aria-label={"Tempo range " + name}
            {...hint(
              "Tempo range",
              following
                ? "Set the fader’s range for when you turn off Sync."
                : "Wide (±100%) runs from a full stop to double speed.",
            )}
            value={d.range}
            onChange={(e) => go("range", +e.target.value)}
          >
            {!tempoRanges.includes(d.range) && (
              <option value={d.range} disabled>
                ±{d.range}%
              </option>
            )}
            {tempoRanges.map((n) => (
              <option key={n} value={n}>
                ±{n}%
              </option>
            ))}
          </select>
          <button
            className="tempoLock"
            data-id={"tempo-lock" + i}
            aria-label={"Lock tempo at zero on deck " + name}
            aria-pressed={!!d.tempo_lock}
            disabled={readOnly}
            data-midi={which + ".reset"}
            {...hint(
              d.tempo_lock ? "Release tempo fader" : "Lock at zero",
              following
                ? "Parks this fader at zero. Sync still follows the master."
                : "Plays at the original BPM until released.",
            )}
            onClick={() => go("tempo_lock", d.tempo_lock ? 0 : 1)}
          >
            <Icon name={d.tempo_lock ? "lock" : "unlock"} size={12} />
            0%
          </button>
          <Fader
            name={following ? "Parked" : "Tempo"}
            parked={!!following}
            pickup={
              !following && d.held_bpm != null
                ? (d.held_bpm / d.marks.bpm - 1) * 100
                : undefined
            }
            onReset={() => go("reset_pitch")}
            v={d.pitch}
            min={-d.range}
            max={d.range}
            signal={i + ".pitch"}
            zero={0}
            step={0.01}
            units="pitch"
            on={(x) => slide(i, d, "pitch", x)}
            muted={readOnly || !!d.tempo_lock}
            vertical
            pitch
          />
        </div>
      )}
    </section>
  );
}
