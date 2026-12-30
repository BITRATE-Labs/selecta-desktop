import { useState } from "react";
import { useRoomView } from "../deck-presentation";
import { type Song, type Side, type Snapshot, type Library } from "../api";
import { OpenBeatport, type EntryPoint } from "../beatport";
import { BufferHints } from "../buffer-hint-feed";
import { TrackOptions, ListEdit } from "../library-parts";

import type { deckTracks, deckSongs } from "./deck-tracks";
import type { useLoads } from "./loads";

type Selected = { deck: Side; song: Song; at: { x: number; y: number } };

export function useTrackMenu() {
  const [trackMenu, showTrackMenu] = useState<Selected>();
  const [newList, setNewList] = useState<string>();
  return { trackMenu, showTrackMenu, newList, setNewList };
}

export function TrackMenu({
  selection: { trackMenu, showTrackMenu, newList, setNewList },
  lib,
  tracks: { can, loadTrack },
  put,
  openBeatport,
}: {
  selection: ReturnType<typeof useTrackMenu>;
  lib: Library;
  tracks: ReturnType<typeof deckTracks>;
  put: ReturnType<typeof useLoads>["put"];
  openBeatport: (entry?: EntryPoint) => void;
}) {
  const density = useRoomView();
  const deck = trackMenu?.deck;
  const fold =
    deck !== undefined && !!(density.others & (1 << deck)) ? (
      <button
        type="button"
        className="bare"
        data-id="toggle-deck-controls"
        onClick={() => {
          density.toggle(deck);
          showTrackMenu(undefined);
        }}
      >
        {density.folded & (1 << deck) ? "Expand" : "Collapse"} deck {deck + 1}
      </button>
    ) : null;
  return (
    <>
      <OpenBeatport.Provider value={openBeatport}>
        {trackMenu && (
          <TrackOptions
            at={trackMenu.at}
            deckAction={fold}
            song={trackMenu.song}
            close={() => showTrackMenu(undefined)}
            source=""
            lib={lib}
            can={[can(0), can(1), can(2), can(3)]}
            put={(side, t) =>
              side === undefined ? put(undefined, t) : loadTrack(side, t.id)
            }
            rename={(id) => {
              showTrackMenu(undefined);
              setNewList(id);
            }}
          />
        )}
      </OpenBeatport.Provider>
      {newList && (
        <ListEdit
          lists={lib.catalog?.playlists}
          job={{ action: "create", id: newList }}
          close={() => setNewList(undefined)}
        />
      )}
    </>
  );
}

export function DeckBuffers({
  s,
  songs,
}: {
  s: Snapshot;
  songs: ReturnType<typeof deckSongs>;
}) {
  const b = s.view.board,
    { review, room } = s;
  return (
    <>
      {!review &&
        b.decks.map(
          (deck, i) =>
            deck.length > 0 && (
              <BufferHints
                key={i}
                deck={deck}
                side={i as Side}
                song={songs[i]}
                room={room ?? undefined}
              />
            ),
        )}
    </>
  );
}
