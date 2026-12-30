import { deckTarget } from "../track-placement";
import { WaveMonitor } from "../desk-monitor";
import { ChatHost, useChatDock } from "../room-chat-dock";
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
import type { useExplorer } from "../explorer";
import { Mixer } from "../mixer";
import { useLayout } from "../layout";
import { standardJumps, alternateJumps } from "../music";
import { LibraryDivider, SideLibrary } from "../library-resize";

import {
  Fragment,
  useSyncExternalStore,
  type ReactNode,
  type RefCallback,
  type CSSProperties,
} from "react";
import {
  type WorkspaceTile,
  deskTree,
  mapSplit,
  libraryPlacement,
  split,
} from "../workspace-splits";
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
  showTrackMenu: (target: {
    deck: Side;
    song: Song;
    at: { x: number; y: number };
  }) => void;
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
      trackActions={(song, at) => showTrackMenu({ deck: i, song, at })}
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
  const lanes = split("waves", "y", order);
  return (
    <div
      className="stacked"
      data-axis={lanes.axis}
      data-point="waves"
      ref={setMonitorHost}
    >
      {mapSplit<Side, ReactNode>(
        lanes,
        (i) => {
          const transfer = incoming(room, i);
          const target = deckTarget(
            { i, canLoad: can(i), load: loadTrack, dropFiles },
            !owned(s, i),
            "wave",
          );
          return (
            <div
              key={i}
              className={cssSide(i)}
              data-jog={
                jogLayer(i, s.pads.layer, !!s.review, s.midi_sides) || undefined
              }
              {...target.handlers}
            >
              {target.destination}
              <Wave
                board={b}
                songs={songs}
                d={waveDeck(b.decks[i], transfer)}
                transfer={transfer}
                song={songs[i]}
                preparing={
                  transfer?.id === b.decks[i].id &&
                  !!transfer?.waiting &&
                  !transfer.pages
                }
                i={i}
                view={layout}
                stacked
                stems={s.stems?.decks[i]}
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
          );
        },
        (_, children) => children,
      )}
      <WaveMonitor view={s.view} />
    </div>
  );
}

const width = () => window.innerWidth;
function subscribeWidth(onChange: () => void) {
  window.addEventListener("resize", onChange);
  return () => window.removeEventListener("resize", onChange);
}

export function Workspace({
  s,
  view: { view: mode, layout, patch },
  tracks,
  dropFiles,
  stacked,
  browsing,
  order,
  mixer: { cue, phone, bass },
  show,
  deck,
  header,
  footer,
  library,
  children,
}: DeckLoading & {
  s: Snapshot;
  view: DeskView;
  stacked: boolean;
  browsing: boolean;
  order: Side[];
  mixer: ReturnType<typeof mixerCommands>;
  show: ShowPanel;
  deck: ReturnType<typeof deckColumn>;
  children: ReactNode;
  header: ReactNode;
  footer: ReactNode;
  library: ReactNode;
}) {
  const windowWidth = useSyncExternalStore(subscribeWidth, width, width);
  const minDesk =
    (layout.mixer ? 980 : 810) + Math.max(0, order.length - 4) * 54;
  const wide = windowWidth >= minDesk + 380;
  const chat = useChatDock(
    s,
    windowWidth,
    minDesk,
    layout.library && browsing,
    wide && (layout.libraryDock === "left" || layout.libraryDock === "right"),
  );
  const dock = libraryPlacement(
    layout.libraryDock,
    windowWidth - (chat.zone === "full" ? chat.width : 0) >= minDesk + 380,
    !!s.review,
  );
  const side = dock === "left" || dock === "right";
  const plan = deskTree(layout, order, stacked, browsing || !!s.review, dock);
  const splitProps = { layout, mode, patch, dock } as const;
  const slots = {
    header,
    footer,
    library: (
      <SideLibrary.Provider value={side}>{library}</SideLibrary.Provider>
    ),
    waves: children,
    "wave-grip": <LibraryDivider {...splitProps} upper />,
    "library-grip": <LibraryDivider {...splitProps} />,
    mixer: (
      <Mixer
        dropDeck={(i) => ({
          i,
          canLoad: tracks.can(i),
          load: tracks.loadTrack,
          dropFiles,
        })}
        selectBus={show}
        s={s}
        layout={layout}
        cue={cue}
        phone={phone}
        bass={bass}
      />
    ),
  };
  return mapSplit<WorkspaceTile, ReactNode>(
    plan,
    (key) =>
      typeof key === "number" ? (
        deck(key)
      ) : (
        <Fragment key={key}>{slots[key]}</Fragment>
      ),
    ({ key, axis }, children) => {
      if (key === "workspace")
        return (
          <ChatHost.Provider value={chat.host}>{children}</ChatHost.Provider>
        );
      if (key === "body")
        return (
          <div
            key={key}
            className="workspaceBody"
            data-axis={axis}
            data-library={dock}
            data-chat={chat.zone}
            data-chat-side={chat.side}
            style={
              {
                ...(side && {
                  "--shelf-width": layout.libraryWidth + "%",
                  "--min-performance": minDesk + "px",
                }),
                ...(chat.zone && { "--chat-width": chat.width + "px" }),
              } as CSSProperties
            }
          >
            {children}
            {chat.zone && (
              <aside
                className="chatDock"
                ref={chat.mount}
                aria-label="DJ chat"
                data-agent-secret
              />
            )}
          </div>
        );
      const column = key === "left" || key === "right";
      const mirror =
        layout.mixerDock === "center"
          ? key === "left"
          : layout.mixerDock === "right";
      return (
        <div
          key={key}
          data-axis={axis}
          className={column ? "deckColumn" : key}
          data-inward={(column && layout.inward && mirror) || undefined}
          data-band={key}
          data-point={key === "desk" ? "desk" : undefined}
        >
          {children}
          {key === "desk" && layout.agentMoves && (
            <AgentFlashes list={s.agent_flash} />
          )}
        </div>
      );
    },
  );
}
