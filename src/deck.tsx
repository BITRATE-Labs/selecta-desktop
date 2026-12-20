import { useRef, useState, type DragEvent } from "react";
import {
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
import { MarkJumps } from "./mark-call";
import { hint } from "./deck-hints";
import { Wave } from "./waves";
import { PerformancePads } from "./pads";
import { phaseAt, displayKey, keyHint, tempo, keyboardNotes } from "./music";
import { CueButton } from "./mixer";
import { TrackParts } from "./track-parts";
import { external, complain } from "./api";
import { loadBlock } from "./panels";
import { PassDeck } from "./pass-deck";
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
        title="Show more beats"
        aria-label="Zoom out"
        disabled={layout.zoom >= maximum}
        onClick={() => patch({ zoom: changeScale(layout.zoom, true, maximum) })}
      >
        <Icon name="minus" size={14} />
      </button>
      <span title={layout.zoom + " beats visible"} className="zoomCount">
        {layout.zoom}
      </span>
      <button
        data-id="zoom-in"
        title="Show fewer beats"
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
function DropDistance({ d }: { d: Deck }) {
  const m = d.marks;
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
      title={delta < 0 ? "Bars past the drop" : "Bars to the drop"}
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
  dropFiles,
  quant,
  setQuant,
  canLoad,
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
  load: (i: Side, id?: string) => void;
  dropFiles: (i: Side, data: DataTransfer, available: boolean) => void;
  quant: boolean;
  setQuant: () => void;
  canLoad: boolean;
  jumps: number[];
  settings: (page: number) => void;
  cues: () => void;
}) {
  const [bars, setBars] = useState(4),
    [jump, selectJump] = useState(8),
    [over, highlight] = useState(false);
  const pressedControl = useRef(false);
  const b = s.view.board,
    d = b.decks[i],
    room = s.room;
  const name = letter(i),
    transfer = room?.group?.decks[i],
    wave = waveDeck(d, transfer),
    waiting = transfer?.id === d.id && transfer.waiting,
    ready = !!d.length,
    shift = d.key_pad ? keyboardNotes[d.key_pad - 1] : d.key_shift,
    empty = d.id === blank,
    mine = owned(s, i),
    following = d.sync && d.leader !== i,
    readOnly = !ready || !mine || !!s.checking?.[i];
  const forecast = s.plan?.decks[i],
    pending =
      forecast && forecast.id === d.id && forecast.playing !== d.playing;
  const loop = d.loop_out > d.loop_in;
  const error = loadError(s, i);
  const go = (op: string, v = 0) =>
    act(i, d, op, v, quant && ["play", "pause"].includes(op));
  const phase = phaseAt(d.pos, d.marks.grid, d.marks.bpm);
  const held = d.holding;
  const stopCue = () => go("cue_off");
  const noWave = stacked || !layout.detail;
  const which = cssSide(i);
  const jumpsByTime = layout.markPosition === "time";
  const draggableSong =
    !empty && song && song.id === d.id && !song.remote && !song.unavailable
      ? song
      : undefined;
  const marks =
    layout.marks && ready ? (
      <MarkJumps i={i} s={s} songs={songs} disabled={readOnly} />
    ) : null;
  function accept(e: DragEvent) {
    return canLoad && acceptsTrack(e.dataTransfer, i);
  }
  return (
    <section
      className={"deck " + which + (over && canLoad ? " over" : "")}
      data-point={"deck" + i}
      aria-label={"Deck " + name}
      onDragOver={(e) => {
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
        if (hasFiles(e.dataTransfer)) dropFiles(i, e.dataTransfer, canLoad);
        else if (accept(e)) load(i, e.dataTransfer.getData(musicType));
        else if (acceptsTrack(e.dataTransfer, i) && !s.review)
          complain(loadBlock((s.plan || b).decks[i], s, i));
      }}
    >
      <div className="deckBody">
        <div
          className="deckHead"
          draggable={!!draggableSong}
          onPointerDownCapture={(e) => {
            pressedControl.current = !!(e.target as Element).closest(
              'button, input, select, a, [role="button"], [role="menu"]',
            );
          }}
          onDragStart={(e) => {
            if (!draggableSong || pressedControl.current) {
              e.preventDefault();
              return;
            }
            grabTrack(e.dataTransfer, draggableSong, { deck: i });
          }}
        >
          <div
            className={
              "deckNo" +
              (s.pads.layer[i] && !s.review ? " activeLayer" : "") +
              (s.pads.layer_key[i & 1] ? " switchingLayer" : "")
            }
            data-hint={
              s.pads.layer[i] && !s.review
                ? "Jog · " +
                  (s.pads.bend_only[i] ? "Pitch bend only" : "Vinyl touch")
                : "Deck " + name
            }
          >
            {name}
          </div>
          {ready && draggableSong && <Cover key={d.id} id={d.id} />}
          <div className="trackInfo" data-midi={"abcd"[i] + ".load"}>
            {empty ? (
              canLoad ? (
                <button
                  type="button"
                  className="bare emptyLoad"
                  aria-label={"Load selection on deck " + name}
                  data-hint={
                    "Drop a track here or press " +
                    name +
                    " to load your selection"
                  }
                  onClick={() => load(i)}
                >
                  <Icon name="plus" size={14} /> Load track
                </button>
              ) : (
                <span className="vacant">Empty deck</span>
              )
            ) : (
              <>
                <h2 data-hint={song?.title}>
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
                  </div>
                )}
              </>
            )}
          </div>
          {!empty && room?.role === "solo" && !s.review && (
            <button
              className="gridEdit bare eject"
              data-id={"eject" + i}
              disabled={
                !mine ||
                !!s.checking?.[i] ||
                held ||
                !!d.jog?.touch ||
                !!d.jog?.frames ||
                !!pending ||
                (d.playing && !s.deck_settings.live_eject)
              }
              aria-label={"Eject deck " + name}
              {...hint(
                "Eject track",
                d.playing && !s.deck_settings.live_eject
                  ? "Pause first. Change protection in Layout, Decks."
                  : "Clear deck " + name + " and keep the mixer settings.",
              )}
              onClick={() =>
                go("unload", d.playing && s.deck_settings.live_eject ? 1 : 0)
              }
            >
              <Icon name="eject" size={17} />
            </button>
          )}
          <div className={"tempo" + (ready ? "" : " unset")}>
            {ready ? (
              <strong>{tempo(bpm(b, i))}</strong>
            ) : (
              <i aria-hidden="true" />
            )}
            <small>BPM</small>
          </div>
          {(layout.parts ||
            s.pads.dual[i & 1] ||
            d.part_eq ||
            d.parts != null) && <TrackParts s={s} i={i} readOnly={readOnly} />}
          <button
            className="gridEdit bare"
            data-id={"points" + i}
            disabled={readOnly}
            onClick={cues}
            {...hint(
              "Memory cues and loops",
              "Save a point or loop, jump back to it, or remove it.",
            )}
            aria-label={"Cues and loops " + name}
          >
            <Icon name="mark" size={17} />
          </button>
          <button
            className="gridEdit bare gridLabel"
            aria-label={"Grid and cues " + name}
            {...hint(
              "Grid & cues",
              "Set the starting cue, mark the drop or adjust the beatgrid.",
            )}
            disabled={readOnly || !!song?.remote}
            data-id={"edit" + i}
            onClick={edit}
          >
            Grid
          </button>
        </div>
        <div
          className={
            "timingLine" +
            (empty && !error && !s.checking?.[i] && !external(s.audio, i)
              ? " vacant"
              : "")
          }
        >
          <span className={"trackStatus " + (d.playing ? "running" : "")}>
            {external(s.audio, i)
              ? s.audio.local.line[i]
                ? "Line"
                : "Phono"
              : s.checking?.[i]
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
          {ready && layout.times !== "remaining" && (
            <time title="Elapsed">{clock(d.pos)}</time>
          )}
          {ready && layout.times !== "elapsed" && (
            <time title="Remaining" className="remaining">
              −{clock(d.length - d.pos)}
            </time>
          )}
          {jumpsByTime && marks}
          <span className="grow" />
          {layout.dropCount && ready && d.marks.drop > 0 && (
            <DropDistance d={d} />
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
        {!noWave && (
          <Wave
            key={d.id + "detail"}
            preparing={waiting && !transfer?.pages}
            d={wave}
            song={song}
            i={i}
            view={layout}
            readonly={!mine}
            error={error}
            load={canLoad ? () => load(i) : undefined}
          />
        )}
        {layout.overview && (
          <Wave
            key={d.id + "all"}
            preparing={waiting && !transfer?.pages}
            d={wave}
            song={song}
            i={i}
            view={layout}
            overview
            stems={s.stems?.decks[i]}
            available={transfer?.id === d.id ? transfer.available : undefined}
            readonly={!mine}
          />
        )}
        {error && noWave && <small className="bad warning">{error}</small>}
        <div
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
                    data-midi={"abcd"[i] + ".loop"}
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
                    data-midi={"abcd"[i] + ".back"}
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
                    data-midi={"abcd"[i] + ".ahead"}
                    aria-label={"Jump forward " + jump + " bars"}
                    onClick={() => go("jump", jump)}
                  >
                    <Icon name="jump" />
                  </button>
                </div>
              )}
            </div>
          )}
          <div className="transport">
            <button
              data-midi={"abcd"[i] + ".hold"}
              className={"playRing hold " + (held ? "lit" : "")}
              aria-label={"Hold Cue " + name}
              {...hint(
                "Hold Cue · " + hotkey(i, "S", "K"),
                d.playing && !d.holding
                  ? "Pause to listen from the saved cue."
                  : "Hold to play from the saved cue. Release to stop and return to it.",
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
              data-midi={"abcd"[i] + ".play"}
              data-id={"play" + i}
              className={"playRing play " + (d.playing ? "lit" : "")}
              data-hint={
                (d.playing ? "Pause" : "Play") +
                " " +
                name +
                " · " +
                hotkey(i, "A", "L")
              }
              aria-label={(d.playing ? "Pause" : "Play") + " " + name}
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
              <Icon name={d.playing ? "pause" : "play"} fill size={24} />
              <span className="sr">{d.playing ? "Pause" : "Play"}</span>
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
      {layout.pitch && (
        <div className="tempoRail">
          <select
            disabled={readOnly}
            data-midi={"abcd"[i] + ".range"}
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
                : "Return to the track’s original BPM and ignore fader movement until unlocked.",
            )}
            onClick={() => go("tempo_lock", d.tempo_lock ? 0 : 1)}
          >
            <Icon name={d.tempo_lock ? "lock" : "unlock"} size={12} />
            0%
          </button>
          <Fader
            name={following ? "Parked" : "Tempo"}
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
