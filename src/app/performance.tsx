import { jogLayer } from "../deck-order";
import { AgentFlashes } from "../agent-flash";
import {
  type Song,
  cssSide,
  type Side,
  type Snapshot,
  type Library,
  complain,
  issue,
  waveDeck,
  incoming,
} from "../api";
import { PlayheadGrip, Wave } from "../waves";
import { Strip, loadError, owned } from "../deck";
import { hasFiles, useExplorer } from "../explorer";
import { acceptsTrack, musicType } from "../track-drag";
import { Mixer } from "../mixer";
import { useLayout } from "../layout";
import { standardJumps, alternateJumps } from "../music";
import { LibraryDivider } from "../library-resize";

import type { ReactNode, RefCallback } from "react";
import type { deckSongs, deckTracks } from "./deck-tracks";
import type { Panel, ShowPanel } from "./panels";
import type { useLoads } from "./loads";
import type { mixerCommands } from "./mixer";

type DeskView = ReturnType<typeof useLayout>;
type DeckTracks = ReturnType<typeof deckTracks>;
type DeckLoading = {
  tracks: DeckTracks;
  dropFiles: ReturnType<typeof useExplorer>;
};
type DeckProps = DeckLoading & {
  s: Snapshot;
  songs: ReturnType<typeof deckSongs>;
  layout: DeskView["layout"];
  stacked: boolean;
  lib: Library;
  show: ShowPanel;
  cue: (side: Side) => void;
  q: (side: Side) => boolean;
  replacement: ReturnType<typeof useLoads>["replacement"];
  editPage: (page: number) => void;
  showTrackMenu: (target: { song: Song; at: { x: number; y: number } }) => void;
};

export function deckColumn({
  s,
  songs,
  layout,
  stacked,
  lib,
  show,
  cue,
  q,
  tracks: { can, deckSong, loadTrack },
  dropFiles,
  replacement,
  editPage,
  showTrackMenu,
}: DeckProps) {
  const review = s.review;
  const deck = (i: Side) => (
    <Strip
      trackActions={(song, at) => showTrackMenu({ song, at })}
      key={(review?.key || "live") + i}
      s={s}
      i={i}
      song={deckSong(i)}
      songs={songs}
      jumps={
        s.pads.pages[i]
          ? (lib.catalog?.jumps2 ?? alternateJumps)
          : (lib.catalog?.jumps ?? standardJumps)
      }
      settings={(page) => {
        editPage(page);
        show("jumps");
      }}
      cues={() => {
        if (songs[i]?.remote)
          return complain("Cues need your own copy of this track");
        show(("cues" + i) as Panel);
      }}
      edit={() => show(("edit" + i) as Panel)}
      cue={cue}
      layout={layout}
      stacked={stacked}
      load={loadTrack}
      dropFiles={dropFiles}
      canLoad={can(i)}
      replacement={replacement(i)}
      quant={!!q(i)}
      setQuant={() => issue("midi_view", { side: i, quant: !q(i) })}
    />
  );
  return deck;
}

export function StackedWaves({
  s,
  songs,
  view: { layout, patch },
  order,
  tracks: { can, loadTrack },
  dropFiles,
  setMonitorHost,
  headPercent,
  setHeadDraft,
}: DeckLoading & {
  s: Snapshot;
  songs: ReturnType<typeof deckSongs>;
  view: DeskView;
  order: Side[];
  setMonitorHost: RefCallback<HTMLDivElement>;
  headPercent: number;
  setHeadDraft: (value: number | undefined) => void;
}) {
  const b = s.view.board,
    room = s.room;
  return (
    <div className="stacked" data-point="waves" ref={setMonitorHost}>
      {order.map((i) => (
        <div
          key={i + "-" + b.decks[i].id}
          className={cssSide(i)}
          data-jog={jogLayer(i, s.pads.layer, !!s.review) || undefined}
          onDragOver={(e) => {
            if (!owned(s, i)) {
              e.currentTarget.classList.remove("dropWave");
              e.preventDefault();
              e.stopPropagation();
              e.dataTransfer.dropEffect = "none";
              return;
            }
            if (
              hasFiles(e.dataTransfer)
                ? can(i)
                : acceptsTrack(e.dataTransfer, i)
            ) {
              e.preventDefault();
              e.dataTransfer.dropEffect = "copy";
              if (can(i)) e.currentTarget.classList.add("dropWave");
            }
          }}
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null))
              e.currentTarget.classList.remove("dropWave");
          }}
          onDrop={(e) => {
            e.currentTarget.classList.remove("dropWave");
            if (!owned(s, i)) {
              e.preventDefault();
              e.stopPropagation();
              return;
            }
            if (hasFiles(e.dataTransfer)) {
              e.preventDefault();
              dropFiles(i, e.dataTransfer, can(i), !e.altKey);
              return;
            }
            if (!acceptsTrack(e.dataTransfer, i)) return;
            e.preventDefault();
            loadTrack(
              i,
              e.dataTransfer.getData(musicType),
              !e.altKey,
              e.dataTransfer,
            );
          }}
        >
          <Wave
            board={b}
            songs={songs}
            d={waveDeck(b.decks[i], incoming(room, i))}
            song={songs[i]}
            preparing={
              incoming(room, i)?.id === b.decks[i].id &&
              !incoming(room, i)?.pages
            }
            i={i}
            view={layout}
            stacked
            playhead={headPercent / 100}
            readonly={!owned(s, i)}
            error={loadError(s, i)}
            load={can(i) ? () => loadTrack(i) : undefined}
          />
          {!layout.locked && b.decks[i].id && (
            <PlayheadGrip
              value={headPercent}
              preview={setHeadDraft}
              commit={(playhead) => patch({ playhead })}
            />
          )}
        </div>
      ))}
    </div>
  );
}

export function Performance({
  s,
  view: { view: mode, layout, patch },
  stacked,
  browsing,
  order,
  mixer: { cue, phone, bass },
  show,
  deck,
  children,
}: {
  s: Snapshot;
  view: DeskView;
  stacked: boolean;
  browsing: boolean;
  order: Side[];
  mixer: ReturnType<typeof mixerCommands>;
  show: ShowPanel;
  deck: ReturnType<typeof deckColumn>;
  children: ReactNode;
}) {
  const review = s.review;
  const splitProps = { layout, mode, patch };
  return (
    <>
      <div className="performance">
        {children}
        {stacked && (browsing || review) && (
          <LibraryDivider {...splitProps} upper />
        )}
        <div className="desk" data-point="desk">
          <div className="deckColumn">
            {order.filter((_, n) => n % 2 === 0).map(deck)}
          </div>
          <Mixer
            selectBus={show}
            s={s}
            layout={layout}
            cue={cue}
            phone={phone}
            bass={bass}
          />
          <div className="deckColumn">
            {order.filter((_, n) => n % 2 === 1).map(deck)}
          </div>
          {layout.agentMoves && <AgentFlashes list={s.agent_flash} />}
        </div>
      </div>
      {(browsing || review) && <LibraryDivider {...splitProps} />}
    </>
  );
}
