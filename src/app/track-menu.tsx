import { useCallback, useState } from "react";
import type { Side, Snapshot, Library, Song } from "../api";
import { OpenBeatport, type EntryPoint } from "../beatport";
import { BufferHints } from "../buffer-hint-feed";
import { DeckMenu, type DeckSlots } from "../deck-menu";
import type { StripProps } from "../deck-state";
import { TrackOptions, ListEdit } from "../library-parts";

import type { deckTracks, deckSongs } from "./deck-tracks";
import type { useLoads } from "./loads";

import type { TrackSelection } from "../track-handle";

export function useTrackMenu() {
  const [trackMenu, showTrackMenu] = useState<TrackSelection>();
  const [newList, setNewList] = useState<string>();
  return { trackMenu, showTrackMenu, newList, setNewList };
}

export function TrackMenu({
  selection: { trackMenu, showTrackMenu, newList, setNewList },
  lib,
  tracks: { can, loadTrack },
  put,
  openBeatport,
  strip,
  arrange,
}: {
  selection: ReturnType<typeof useTrackMenu>;
  lib: Library;
  tracks: ReturnType<typeof deckTracks>;
  put: ReturnType<typeof useLoads>["put"];
  openBeatport: (entry?: EntryPoint) => void;
  strip: (i: Side) => StripProps;
  arrange: () => void;
}) {
  const close = useCallback(() => showTrackMenu(undefined), [showTrackMenu]);
  const options = (song: Song, slots?: DeckSlots) => (
    <TrackOptions
      {...slots}
      at={trackMenu!.at}
      song={song}
      close={close}
      source=""
      lib={lib}
      can={[can(0), can(1), can(2), can(3)]}
      put={(side, t) =>
        side === undefined ? put(undefined, t) : loadTrack(side, t.id)
      }
      rename={(id) => {
        close();
        setNewList(id);
      }}
    />
  );
  return (
    <>
      <OpenBeatport.Provider value={openBeatport}>
        {trackMenu &&
          (trackMenu.deck === undefined ? (
            options(trackMenu.song)
          ) : (
            <DeckMenu
              key={trackMenu.deck}
              strip={strip(trackMenu.deck)}
              at={trackMenu.at}
              close={close}
              arrange={arrange}
              track={options}
            />
          ))}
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
