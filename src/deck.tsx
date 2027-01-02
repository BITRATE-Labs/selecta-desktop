import { useRef, useSyncExternalStore } from "react";
import { canImportFiles } from "./explorer";
import { deckTarget } from "./track-placement";
import { useDeckFetch } from "./deck-fetch";
import { cssSide, incoming, waveDeck } from "./api";
import { useDeckPresentation, useRoomView } from "./deck-presentation";
import { useGridReview } from "./deck-grid";
import { DeckHeader } from "./deck-header";
import { deckState, type DeckState, type StripProps } from "./deck-state";
import { deckTiming } from "./deck-timing";
import { deckInstruments, tempoRail } from "./deck-transport";
import { Icon } from "./icons";
import type { Layout, Update } from "./layout";
import { MarkJumps } from "./mark-call";
import { onPress, pressOn } from "./play-press";
import { changeScale } from "./visible-audio";
import { Wave } from "./waves";

export { deckLoad, loadError, owned } from "./deck-state";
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
    <div
      className="zoom"
      role="group"
      aria-label="Waveform zoom"
      data-hint="Waveform zoom"
    >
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

function localLoad({ props: { s, i, song }, d }: DeckState) {
  const source = incoming(s.room, i);
  // A failed load can already be represented by a room card without a path.
  return source?.id === d.id && source.source
    ? source.source === s.room?.role
    : song?.id === d.id && song.path && !song.remote && !song.unavailable;
}

function LoadFailure({
  state,
  message,
}: {
  state: DeckState;
  message: string;
}) {
  const input = useRef<HTMLInputElement>(null);
  const {
    props: { s, i, canLoad, dropFiles },
    d,
    mine,
    interruption,
  } = state;
  const choose =
    localLoad(state) &&
    mine &&
    canLoad &&
    !interruption &&
    !d.playing &&
    !s.checking?.[i] &&
    !s.copying?.[i] &&
    canImportFiles();
  return (
    <div className="deckFailure">
      <span className="bad" role="status" data-hint={message} data-hint-clip>
        {message}
      </span>
      {choose && (
        <>
          <input
            ref={input}
            type="file"
            hidden
            accept="audio/*,.flac,.wav,.aif,.aiff,.mp3,.m4a,.ogg,.opus"
            onChange={(e) => {
              const field = e.currentTarget;
              if (!field.isConnected || !field.files?.length) return;
              // Same native import, ownership and late-result guards as dropping
              // a file. The replacement must never start playback on its own.
              dropFiles(i, { files: field.files }, true, false);
              field.value = "";
            }}
          />
          <button type="button" onClick={() => input.current?.click()}>
            Choose file…
          </button>
        </>
      )}
    </div>
  );
}

function deckWaves(state: DeckState, folded: boolean) {
  const {
    props: { s, i, song, songs, layout, load, canLoad },
    d,
    transfer,
    preparing,
    noWave,
    mine,
    error,
    locked,
  } = state;
  if (error && !state.ready)
    return (
      <LoadFailure
        key={[s.room?.invite, i, d.id, d.rev].join("/")}
        state={state}
        message={error}
      />
    );
  const b = s.view.board,
    room = s.room,
    wave = waveDeck(d, transfer);
  return (
    <div className="deckWaves">
      {!folded && !noWave && (
        <Wave
          board={b}
          songs={songs}
          key="detail"
          stems={s.stems?.decks[i]}
          transfer={transfer}
          preparing={preparing}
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
          key="all"
          preparing={preparing}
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
  const { i, layout } = props;
  const presentation = useDeckPresentation(i);
  const density = useRoomView();
  const folded = !!(density.folded & (1 << i));
  useSyncExternalStore(onPress, () => pressOn(i));
  const fetching = useDeckFetch(i);
  const state = deckState(props);
  const { name, locked, jog, error, noWave } = state;
  const target = deckTarget(props, locked, "deck");
  const pendingGrid = useGridReview(state);
  const marks = markButtons(state);
  const which = cssSide(i);
  const pitch = presentation ? presentation === "full" : layout.pitch;
  return (
    <section
      className={"deck " + which}
      data-jog={jog}
      data-compact={folded || undefined}
      data-locked={locked || undefined}
      data-loading={(!state.empty && !state.ready && !error) || undefined}
      data-point={"deck" + i}
      aria-label={"Deck " + name + (locked ? ", locked" : "")}
      {...target.handlers}
    >
      {target.destination}
      <DeckHeader state={state} pendingGrid={pendingGrid} />
      <div className="deckRow">
        <div className="deckBody">
          {deckTiming(state, marks, density)}
          {deckWaves(state, folded)}
          {fetching && (
            <small
              className="warning"
              role="status"
              data-id={"deck-fetch-" + i}
            >
              {fetching}
            </small>
          )}
          {error && state.ready && noWave && (
            <small className="bad warning">{error}</small>
          )}
          {!folded && deckInstruments(state, marks)}
        </div>
        {!folded && pitch && tempoRail(state)}
      </div>
    </section>
  );
}
