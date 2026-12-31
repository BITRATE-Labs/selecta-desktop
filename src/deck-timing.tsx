import type { ReactNode } from "react";
import { bpm, clock, external, HZ, type Deck } from "./api";
import { DeckSilence } from "./deck-silence";
import type { useRoomView } from "./deck-presentation";
import { titleMenu } from "./deck-header";
import type { DeckState } from "./deck-state";
import { Icon } from "./icons";
import { CueButton } from "./mixer";
import { phaseAt } from "./music";
import { PassDeck, showsOwner } from "./pass-deck";
import { ChannelMeter } from "./widgets";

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

function dropCount(state: DeckState) {
  const {
    props: { song, layout },
    d,
    ready,
  } = state;
  if (!layout.dropCount || !ready || d.no_tempo) return null;
  const primaryDrop =
    song?.phrases === undefined
      ? d.marks.drop > 0
        ? d.marks.drop
        : null
      : song.primary_drop;
  return primaryDrop == null ? null : <DropDistance d={d} drop={primaryDrop} />;
}

function activity(state: DeckState) {
  const {
    props: { s, i },
    d,
    ready,
    empty,
  } = state;
  if (d.holding) return "Cue";
  if (d.playing) return bpm(s.view.board, i) === 0 ? "Stop" : "Play";
  if (ready) return d.pos >= d.length ? "End" : "Ready";
  return empty ? "Empty" : "Wait";
}

// A disconnected deck retains its transport flags. Show the connection
// status before reading those flags or inspecting the local input.
function statusText(state: DeckState) {
  const {
    props: { s, i },
    ready,
    interruption,
    error,
    waiting,
  } = state;
  if (ready && interruption)
    return interruption === "Reconnecting" ? "Wait" : "Off";
  if (external(s.audio, i)) return s.audio.local.line[i] ? "Line" : "Phono";
  if (s.checking?.[i] || s.copying?.[i]) return "Wait";
  if (error) return "Error";
  if (waiting) return "Wait";
  return activity(state);
}

function timingClass(state: DeckState) {
  const {
    props: { s, i },
    empty,
    error,
  } = state;
  return (
    "timingLine" +
    (empty &&
    !error &&
    !s.checking?.[i] &&
    !s.copying?.[i] &&
    !external(s.audio, i)
      ? " vacant"
      : "")
  );
}

function beatPhase(d: Deck) {
  const phase = phaseAt(d.pos, d.marks.grid, d.marks.bpm);
  return (
    <div
      className="phase"
      data-beat={phase.beat}
      aria-label={"Bar " + phase.bar + " · beat " + phase.beat + " of 4"}
    >
      <span>Beat {phase.beat}</span>
      {[1, 2, 3, 4].map((n) => (
        <i key={n} className={n === phase.beat ? "hit" : ""} />
      ))}
    </div>
  );
}

export function deckTiming(
  state: DeckState,
  marks: ReactNode,
  density: ReturnType<typeof useRoomView>,
) {
  const {
    props: { s, i, layout, cue, openMenu },
    d,
    ready,
    running,
    interruption,
    jumpsByTime,
  } = state;
  const room = s.room;
  const folded = !!(density.folded & (1 << i));
  const viewHint = (folded ? "Expand deck " : "Collapse deck ") + (i + 1);
  return (
    <div
      className={timingClass(state)}
      onContextMenu={(e) => titleMenu(e, openMenu)}
    >
      <span
        className={"trackStatus " + (running ? "running" : "")}
        data-hint={ready ? interruption : undefined}
      >
        {statusText(state)}
      </span>
      {ready && layout.times !== "remaining" && <time>{clock(d.pos)}</time>}
      {ready && layout.times !== "elapsed" && (
        <time className="remaining">−{clock(d.length - d.pos)}</time>
      )}
      {jumpsByTime && marks}
      <span className="grow" />
      <DeckSilence s={s} i={i} />
      {dropCount(state)}
      {ready && d.has_grid !== false && beatPhase(d)}
      {showsOwner(room, d) && (
        <PassDeck key={d.id + "." + d.rev} i={i} room={room} d={d} />
      )}
      {!layout.mixer && (
        <div className="external">
          <ChannelMeter horizontal s={s} i={i} />
          <CueButton s={s} i={i} cue={cue} />
        </div>
      )}
      {!!(density.others & (1 << i)) && (
        <button
          className="bare deckFold"
          aria-expanded={!folded}
          data-id={"deck-fold-" + (i + 1)}
          aria-label={viewHint}
          data-hint={viewHint}
          onClick={() => density.toggle(i)}
        >
          <Icon name="down" size={14} />
          <span>{folded ? "Expand" : "Collapse"}</span>
        </button>
      )}
    </div>
  );
}
