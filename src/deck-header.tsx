import { creditOf } from "./display-credits";
import { TrackName } from "./track-name";
import { useEffect, useRef, useState } from "react";
import {
  blank,
  cssSide,
  external,
  issue,
  incoming,
  roleName,
  letter,
  listening,
  mayUse,
  type Deck,
  type Side,
  type Snapshot,
} from "./api";
import { Cover } from "./cover";
import { NoteButton } from "./library-note-card";
import { useVisibleSides } from "./deck-count";
import type { DeckState } from "./deck-state";
import type { gridReview } from "./grid-review";
import { Icon } from "./icons";
import { displayKey, keyHint, keyboardNotes, tempo } from "./music";
import { gridHint } from "./room-cues";
import { startRowDrag } from "./row-drag";
import { TrackParts } from "./track-parts";
import { grabTrack } from "./track-drag";

function ejectBusy(state: DeckState) {
  const {
    props: { s, i },
    d,
    pending,
    mine,
  } = state;
  const held = d.holding;
  return (
    !mine ||
    !!s.checking?.[i] ||
    held ||
    !!d.jog?.touch ||
    !!d.jog?.frames ||
    !!pending
  );
}

function useEject(state: DeckState) {
  const {
    props: { s, i, replacement },
    empty,
    d,
  } = state;
  const room = s.room;
  const ejectBlocked = ejectBusy(state);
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
  return { ejectBlocked, ejectKey, ejectTarget, askEject };
}

type Eject = ReturnType<typeof useEject>;

function confirmation(state: DeckState, eject: Eject) {
  const {
    props: { i, song, replacement },
    name,
    d,
    locked,
  } = state;
  const { ejectTarget, ejectKey, askEject } = eject;
  if (!ejectTarget && !replacement) return null;
  return (
    <>
      {ejectTarget && ejectTarget === ejectKey && (
        <div
          className="liveReplace liveEject"
          role="group"
          aria-label={"Eject deck " + name}
          onBlur={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget)) askEject(undefined);
          }}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.stopPropagation();
              askEject(undefined);
            }
          }}
        >
          <strong>{song ? <TrackName song={song} /> : "Deck " + name}</strong>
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
          className="liveReplace loadPrompt"
          role="group"
          aria-label={"Replace track on deck " + name}
        >
          <span className="loadReason" role="status">
            Deck {name} {replacement.inMix ? "is on Master" : "is playing"}
          </span>
          <strong data-hint={replacement.title}>{replacement.title}</strong>
          <div>
            <button
              data-current={replacement.choice === "load" || undefined}
              data-id={"replace-live-" + i}
              data-hint="Stop the current track and load this one"
              onClick={() => replacement.confirm(false)}
            >
              Load
            </button>
            <button
              data-current={replacement.choice === "mute" || undefined}
              data-id={"mute-load-" + i}
              data-hint="Lower the channel fader to zero and load this track"
              onClick={() => replacement.confirm(true)}
            >
              Mute &amp; load
            </button>
            <button
              data-current={replacement.choice === "cancel" || undefined}
              aria-label="Cancel load"
              onClick={replacement.cancel}
            >
              <Icon name="close" size={16} />
            </button>
          </div>
        </div>
      )}
    </>
  );
}

function ejectButton(state: DeckState, eject: Eject) {
  const {
    props: { s, i },
    d,
    empty,
    name,
    go,
  } = state;
  const { ejectBlocked, ejectKey, askEject } = eject;
  const room = s.room;
  if (empty || d.owner !== room?.role || s.review) return null;
  return (
    <button
      className="gridEdit bare eject"
      data-id={"eject" + i}
      disabled={ejectBlocked || (room?.role !== "solo" && d.playing)}
      aria-label={"Eject deck " + name}
      data-hint="Eject track"
      onClick={() =>
        ejectKey
          ? askEject(ejectKey)
          : go("unload", d.playing && s.deck_settings.live_eject ? 1 : 0)
      }
    >
      <Icon name="eject" size={17} />
    </button>
  );
}

function switchingLayer(s: Snapshot, i: Side) {
  return s.midi_sides
    ? s.midi_sides.some((side, index) => i === side && s.pads.layer_key[index])
    : s.pads.layer_key[i & 1];
}

function cloneButton(state: DeckState) {
  const {
    props: { s, i },
    jog,
    name,
    ready,
    locked,
  } = state;
  const jogName =
    jog === "LR" ? "Both jogs" : jog === "L" ? "Left jog" : "Right jog";
  const switching = switchingLayer(s, i);
  const disabled =
    !ready ||
    locked ||
    !!s.review ||
    !!listening(s) ||
    external(s.audio, i) ||
    !!s.checking?.[i];
  return (
    <button
      type="button"
      data-id={"clone-" + i}
      disabled={disabled}
      popoverTarget={"clone-to-" + i}
      aria-label={
        "Clone deck " +
        name +
        (jog ? ", " + jogName.toLowerCase() + " selected" : "")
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
        (switching ? " switchingLayer" : "")
      }
      data-hint={
        jog
          ? jogName +
            " · " +
            (s.pads.bend_only[i] ? "Pitch bend only" : "Vinyl touch")
          : "Clone deck " + name
      }
    >
      {jog && <span aria-hidden="true">{jog}</span>}
      {name}
    </button>
  );
}

// A stopped platter can still be held, moving or waiting on a scheduled start.
function inMotion(other: Deck, s: Snapshot, j: Side) {
  return (
    other.playing ||
    s.plan?.decks[j]?.playing ||
    other.holding ||
    other.offered ||
    other.jog?.touch ||
    other.jog?.reverse
  );
}

function cloneBlocked(state: DeckState, j: Side, other: Deck) {
  const {
    props: { s },
    locked,
  } = state;
  return (
    locked ||
    listening(s) ||
    inMotion(other, s, j) ||
    s.checking?.[j] ||
    s.copying?.[j] ||
    external(s.audio, j) ||
    (!other.length && other.id !== blank) ||
    !mayUse(other, s) ||
    s.view.board.decks.some((x, k) => k !== j && x.sync && x.leader === j)
  );
}

function cloneMenu(state: DeckState, sides: readonly Side[]) {
  const {
    props: { s, i },
    d,
    name,
  } = state;
  const b = s.view.board;
  return (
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
            const other = b.decks[j];
            const blocked = cloneBlocked(state, j, other);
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
  );
}

function SharedAudio({ state }: { state: DeckState }) {
  const {
    props: { s, i, song },
    d,
  } = state;
  const room = s.room;
  if (!room?.group || !song?.remote || s.review) return null;
  const track = incoming(room, i);
  if (!track?.source || track.id !== d.id || track.source === room.role)
    return null;
  const hint = "Shared by " + roleName(track.source, room.group);
  return (
    <span className="sharedAudio" role="img" aria-label={hint} data-hint={hint}>
      <Icon name="people" size={14} />
    </span>
  );
}

function trackDetails(state: DeckState) {
  const {
    props: { song, layout },
    d,
  } = state;
  const shift = d.key_pad ? keyboardNotes[d.key_pad - 1] : d.key_shift;
  const key = song?.key || "";
  return (
    <div>
      <SharedAudio state={state} />
      <span className="trackArtist" data-hint-clip>
        {(song && creditOf(song).artist) || "Unknown artist"}
      </span>
      <b {...keyHint(key, layout.camelot, shift)}>
        {displayKey(key, layout.camelot, shift) || "–"}
      </b>
      {!d.no_tempo && (
        <span
          className="originalBpm"
          data-hint="Original tempo before sync and pitch adjustments"
        >
          {tempo(d.marks.bpm)} BPM
        </span>
      )}
      {!!song?.damaged_seconds && (
        <span className="damaged">
          {Math.round(song.damaged_seconds)} s damaged
        </span>
      )}
      {song && <NoteButton song={song} deck playlist={!!song.listRow?.note} />}
    </div>
  );
}

function emptyTrack({ props: { i, canLoad, load }, name, locked }: DeckState) {
  if (!canLoad || locked) return <span className="vacant">Empty deck</span>;
  return (
    <button
      type="button"
      className="bare emptyLoad"
      aria-label={"Load selection on deck " + name}
      data-hint={"Drop a track or press " + name}
      onClick={() => load(i)}
    >
      <Icon name="plus" size={14} /> Load track
    </button>
  );
}

function trackInfo(state: DeckState) {
  const {
    props: { s, i, song, trackActions },
    empty,
    ready,
  } = state;
  const room = s.room;
  return (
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
        emptyTrack(state)
      ) : (
        <>
          <h2 data-hint-clip>
            {song && creditOf(song).title ? (
              <TrackName song={song} />
            ) : room?.group ? (
              "Preparing track…"
            ) : (
              "Edit missing"
            )}
          </h2>
          {(ready || song) && trackDetails(state)}
        </>
      )}
    </div>
  );
}

type Grid = ReturnType<typeof gridReview>;
function tempoHint({ d, props: { song }, tempoReading, ready }: DeckState) {
  if (!ready) return;
  const grid = gridHint(song, d.has_grid);
  if (d.no_tempo) return grid;
  return (
    (tempoReading.hint ?? "Original tempo " + tempo(d.marks.bpm) + " BPM") +
    " · " +
    grid
  );
}

function tempoAndGrid(state: DeckState, pendingGrid: Grid) {
  const {
    props: { s, i, song, layout, edit },
    tempoReading: reading,
    d,
    name,
    ready,
    readOnly,
  } = state;
  return (
    <>
      <div
        data-outside={reading.outside}
        className={"tempo" + (ready ? "" : " unset")}
        data-hint={tempoHint(state)}
      >
        {ready ? (
          <strong>{tempo(reading.playing)}</strong>
        ) : (
          <i aria-hidden="true" />
        )}
        {reading.delta ? (
          <span className="tempoDelta" aria-label={reading.hint}>
            {reading.delta}
          </span>
        ) : (
          <small>BPM</small>
        )}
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
        <Icon name="mark" size={15} /> <span>Grid</span>
      </button>
    </>
  );
}

export function DeckHeader({
  state,
  pendingGrid,
}: {
  state: DeckState;
  pendingGrid: Grid;
}) {
  const {
    props: { i, song },
    d,
    empty,
    locked,
    ready,
  } = state;
  const sides = useVisibleSides();
  const pressedControl = useRef(false);
  const eject = useEject(state);
  const draggableSong =
    !empty && song && song.id === d.id && !song.remote && !song.unavailable
      ? song
      : undefined;
  return (
    <>
      {confirmation(state, eject)}
      <div
        data-pointer-group="heading"
        className="deckHead"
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
        {cloneButton(state)}
        {cloneMenu(state, sides)}
        {ejectButton(state, eject)}
        {ready && draggableSong && <Cover key={d.id} id={d.id} />}
        {trackInfo(state)}
        {tempoAndGrid(state, pendingGrid)}
      </div>
    </>
  );
}
