import { useState } from "react";
import { cssSide, waveDeck } from "./api";
import { useDeckPresentation, useRoomView } from "./deck-presentation";
import { useGridReview } from "./deck-grid";
import { DeckHeader } from "./deck-header";
import { deckState, type DeckState, type StripProps } from "./deck-state";
import { deckTiming } from "./deck-timing";
import { deckInstruments, tempoRail } from "./deck-transport";
import { hasFiles } from "./explorer";
import { Icon } from "./icons";
import type { Layout, Update } from "./layout";
import { MarkJumps } from "./mark-call";
import { acceptsTrack, musicType } from "./track-drag";
import { changeScale } from "./visible-audio";
import { Wave } from "./waves";

export { loadError, owned } from "./deck-state";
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

function deckWaves(state: DeckState, folded: boolean) {
  const {
    props: { s, i, song, songs, layout, load, canLoad },
    d,
    transfer,
    waiting,
    noWave,
    mine,
    error,
    locked,
  } = state;
  const b = s.view.board,
    room = s.room,
    wave = waveDeck(d, transfer);
  return (
    <div className="deckWaves">
      {!folded && !noWave && (
        <Wave
          board={b}
          songs={songs}
          key={d.id + "detail"}
          stems={s.stems?.decks[i]}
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
      {(folded || layout.overview) && (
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
    </div>
  );
}

function markButtons(state: DeckState) {
  const {
    props: { s, i, layout, songs },
    ready,
    readOnly,
  } = state;
  return layout.marks && ready ? (
    <MarkJumps
      snapInTransport={layout.transport === "snap"}
      i={i}
      s={s}
      songs={songs}
      disabled={readOnly}
    />
  ) : null;
}

export function Strip(props: StripProps) {
  const { i, layout, dropFiles, load, canLoad } = props;
  const [over, highlight] = useState(false);
  const presentation = useDeckPresentation(i);
  const folded = !!(useRoomView().folded & (1 << i));
  const state = deckState(props);
  const { name, locked, jog, error, noWave } = state;
  const pendingGrid = useGridReview(state);
  const marks = markButtons(state);
  const which = cssSide(i);
  const pitch = presentation ? presentation === "full" : layout.pitch;
  return (
    <section
      className={"deck " + which + (over && canLoad && !locked ? " over" : "")}
      data-jog={jog}
      data-compact={folded || undefined}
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
          load(i, e.dataTransfer.getData(musicType), !e.altKey, e.dataTransfer);
      }}
    >
      <div className="deckBody">
        <DeckHeader state={state} pendingGrid={pendingGrid} />
        {deckTiming(state, marks)}
        {deckWaves(state, folded)}
        {error && noWave && <small className="bad warning">{error}</small>}
        {!folded && deckInstruments(state, marks)}
      </div>
      {!folded && pitch && tempoRail(state)}
    </section>
  );
}
