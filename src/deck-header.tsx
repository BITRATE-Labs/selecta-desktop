import { creditOf } from "./display-credits";
import { TrackName } from "./track-name";
import {
  useEffect,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
} from "react";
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
import { here } from "./crate";
import type { DeckState, StripProps } from "./deck-state";
import type { gridReview } from "./grid-review";
import { Icon } from "./icons";
import { tempoLocked } from "./pickup-rules";
import { withDjs } from "./room-control";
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

/** Whether this deck can be ejected, and whether that needs a second click. */
export function ejectWays(state: DeckState) {
  const {
    props: { s, i, replacement },
    empty,
    d,
  } = state;
  // The open load prompt already decides about the playing track.
  const ejectBlocked = ejectBusy(state) || (d.playing && !!replacement);
  const ejectKey =
    !empty &&
    !s.review &&
    !ejectBlocked &&
    d.playing &&
    !(s.deck_settings.live_eject && !withDjs(s.room))
      ? i + ":" + d.id + ":" + d.rev
      : undefined;
  // Stops first. The group command does both in one step, also in a room.
  const ejectNow = () =>
    void issue("stop_all", {
      decks: [[i, d.id, d.rev]],
      sampler: false,
      unload: true,
    });
  return { ejectBlocked, ejectKey, ejectNow };
}

function useEject(state: DeckState) {
  const ways = ejectWays(state);
  const { ejectKey } = ways;
  const [ejectTarget, askEject] = useState<string>();
  useEffect(() => {
    askEject(undefined);
  }, [ejectKey]);
  const ejectNow = () => {
    askEject(undefined);
    ways.ejectNow();
  };
  return { ...ways, ejectTarget, askEject, ejectNow };
}

type Eject = ReturnType<typeof useEject>;

function confirmation(state: DeckState, eject: Eject) {
  const {
    props: { i, song, replacement },
    name,
    locked,
  } = state;
  const { ejectTarget, ejectKey, askEject, ejectNow } = eject;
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
              onClick={ejectNow}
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

/** The artwork, which ejects its track. */
function artwork(state: DeckState, eject: Eject, art: ReactNode) {
  const {
    props: { s, i },
    d,
    empty,
    name,
    go,
  } = state;
  const { ejectBlocked, ejectKey, askEject, ejectNow } = eject;
  if (empty || d.owner !== s.room?.role || s.review) return art;
  return (
    <button
      className="gridEdit bare eject"
      data-id={"eject" + i}
      disabled={ejectBlocked}
      aria-label={"Eject deck " + name}
      data-hint={
        ejectKey ? "Eject track · Shift-click to eject now" : "Eject track"
      }
      onClick={(e) => {
        if (!d.playing) go("unload");
        else if (ejectKey && !e.shiftKey) askEject(ejectKey);
        else ejectNow();
      }}
    >
      {art}
      <Icon name="eject" size={17} />
    </button>
  );
}

function switchingLayer(s: Snapshot, i: Side) {
  return s.midi_sides
    ? s.midi_sides.some((side, index) => i === side && s.pads.layer_key[index])
    : s.pads.layer_key[i & 1];
}

export function cloneBusy(state: DeckState) {
  const {
    props: { s, i },
    ready,
    locked,
  } = state;
  return (
    !ready ||
    locked ||
    !!s.review ||
    !!listening(s) ||
    external(s.audio, i) ||
    !!s.checking?.[i]
  );
}

function cloneButton(state: DeckState) {
  const {
    props: { s, i },
    jog,
    name,
  } = state;
  const jogName =
    jog === "LR" ? "Both jogs" : jog === "L" ? "Left jog" : "Right jog";
  const switching = switchingLayer(s, i);
  return (
    <button
      type="button"
      data-id={"clone-" + i}
      disabled={cloneBusy(state)}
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

export function cloneBlocked(state: DeckState, j: Side) {
  const {
    props: { s },
    locked,
  } = state;
  const other = s.view.board.decks[j];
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

export function CloneButtons({
  state,
  sides,
  done,
}: {
  state: DeckState;
  sides: readonly Side[];
  done: () => void;
}) {
  const {
    props: { s, i },
    d,
  } = state;
  return sides
    .filter((j) => j !== i)
    .map((j) => {
      const other = s.view.board.decks[j];
      return (
        <button
          type="button"
          key={j}
          disabled={!!cloneBlocked(state, j)}
          className={cssSide(j)}
          data-id={"clone-" + i + "-to-" + j}
          aria-label={"Clone to deck " + letter(j)}
          onClick={() => {
            done();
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
    });
}

function cloneMenu(state: DeckState, sides: readonly Side[]) {
  const {
    props: { i },
    name,
  } = state;
  const id = "clone-to-" + i;
  return (
    <div
      className="cloneDeck"
      id={id}
      popover="auto"
      role="group"
      aria-label={"Clone deck " + name + " to"}
    >
      <strong>Clone deck {name} to</strong>
      <div>
        <CloneButtons
          state={state}
          sides={sides}
          done={() => document.getElementById(id)?.hidePopover()}
        />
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
    props: { s, i, song },
    empty,
    ready,
  } = state;
  const room = s.room;
  return (
    <div className="trackInfo" data-midi={cssSide(i) + ".load"}>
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

export const resetHint = (d: Deck, on: boolean) =>
  "Tempo reset " +
  (on ? "on" : "off") +
  " · Original " +
  tempo(d.marks.bpm) +
  " BPM";

/** The original beside the tempo in use. It is the Reset button too, and lit
 * while that is on. At 0% it keeps its place, so nothing moves. */
function originalTempo(state: DeckState) {
  const {
    props: { i },
    d,
    known,
    readOnly,
    name,
    tempoReading,
    go,
  } = state;
  if (!known || d.no_tempo) return null;
  const on = tempoLocked(d, i);
  const shown = on || tempoReading.away;
  return (
    <button
      className="bare originalBpm"
      data-id={"tempo-reset" + i}
      data-midi={cssSide(i) + ".reset"}
      data-shown={shown || undefined}
      disabled={readOnly || !shown}
      aria-label={
        "Tempo reset, original " + tempo(d.marks.bpm) + " BPM on deck " + name
      }
      aria-pressed={on}
      data-hint={resetHint(d, on)}
      onClick={() => go("tempo_lock", on ? 0 : 1)}
    >
      {tempo(d.marks.bpm)}
    </button>
  );
}

type Grid = ReturnType<typeof gridReview>;
function tempoHint({ d, props: { song }, tempoReading, known }: DeckState) {
  if (!known) return;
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
    known,
    readOnly,
  } = state;
  return (
    <>
      <div
        data-outside={reading.outside}
        className={"tempo" + (known ? "" : " unset")}
        data-hint={tempoHint(state)}
      >
        {known ? (
          <strong>{tempo(reading.playing)}</strong>
        ) : (
          <i aria-hidden="true" />
        )}
        <small>BPM</small>
        {originalTempo(state)}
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

/** The title bar opens one menu wherever it is clicked. */
export function titleMenu(
  e: MouseEvent<HTMLElement>,
  open: StripProps["openMenu"],
) {
  // The bar also holds the small menus of its buttons.
  if ((e.target as Element).closest("[popover]")) return;
  open(here(e));
}

export function DeckHeader({
  state,
  pendingGrid,
}: {
  state: DeckState;
  pendingGrid: Grid;
}) {
  const {
    props: { i, song, openMenu },
    d,
    empty,
    locked,
    known,
  } = state;
  const sides = useVisibleSides();
  const pressedControl = useRef(false);
  const dragged = useRef(false);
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
        onContextMenu={(e) => titleMenu(e, openMenu)}
        draggable={!locked && !!draggableSong}
        onPointerDownCapture={(e) => {
          dragged.current = false;
          pressedControl.current = !!(e.target as Element).closest(
            'button:not(.eject), input, select, a, [role="button"], [role="menu"]',
          );
        }}
        onClickCapture={(e) => {
          // A drag cancelled over the artwork still ends in a click there.
          if (dragged.current && e.detail) e.stopPropagation();
        }}
        onPointerDown={(e) => {
          if (!locked && draggableSong && !pressedControl.current)
            startRowDrag(e.nativeEvent, e.currentTarget, (data) => {
              dragged.current = true;
              // After a drag from the artwork, Space must not eject.
              (e.target as Element).closest<HTMLElement>(".eject")?.blur();
              return grabTrack(data, draggableSong, { deck: i });
            });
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
        {artwork(
          state,
          eject,
          known && draggableSong && <Cover key={d.id} id={d.id} />,
        )}
        {trackInfo(state)}
        {tempoAndGrid(state, pendingGrid)}
      </div>
    </>
  );
}
