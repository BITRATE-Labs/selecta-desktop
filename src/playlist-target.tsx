import { displayed } from "./display-credits";
import { useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { type Library, complain } from "./api";
import { Icon } from "./icons";
import type { PaneView } from "./library-pane-model";
import { writable } from "./master-playlist";
import type { Playlist } from "./music";
import { Pop } from "./pop";
import { listIndex, rankLists, type FoundList } from "./quick-search";
import { PlaylistChoices, type PlaylistOption } from "./playlist-choices";
import { addTracks } from "./track-selection";
import { shownTitle } from "./track-columns";
import "./playlist-target.css";

export type PlaylistChoice = {
  lib: Library;
  lists: ReadonlyMap<string, Playlist>;
  selection?: string;
  choose: (key?: string) => void;
};

export function PlaylistTarget({
  lib,
  lists,
  selection,
  choose,
}: PlaylistChoice) {
  const [open, show] = useState(false);
  if (!lists.size && !selection) return null;
  const title = "Find tracks for a playlist";
  const pick = (key?: string) => {
    show(false);
    choose(key);
  };
  return (
    <>
      <button
        type="button"
        className="playlistTarget"
        aria-label={title}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-pressed={!!selection}
        data-id="playlist-target"
        data-hint={title}
        onClick={() => show(true)}
      >
        <Icon name="playlist" size={15} />
        <span>Playlist</span>
      </button>
      {open &&
        createPortal(
          <Pop
            title="Choose a playlist"
            close={() => show(false)}
            heading={
              <>
                <h2>Choose a playlist</h2>
                {selection && (
                  <button
                    type="button"
                    className="clearSelection bare"
                    data-id="clear-playlist-selection"
                    onClick={() => pick()}
                  >
                    Clear selection
                  </button>
                )}
              </>
            }
          >
            <ChoosePlaylist
              lib={lib}
              lists={lists}
              selection={selection}
              choose={pick}
            />
          </Pop>,
          document.body,
        )}
    </>
  );
}

function ChoosePlaylist({ lib, lists, selection, choose }: PlaylistChoice) {
  const all = useMemo(() => {
    const choices: (PlaylistOption & FoundList)[] = [];
    for (const row of listIndex(lib, [])) {
      const entries = lists.get(row.key)?.ids.length;
      if (!entries) continue;
      choices.push({
        ...row,
        icon: "playlist",
        place: row.place.replace(/^Your playlists(?: › |$)/, ""),
        list: row,
        entries,
      });
    }
    return choices;
  }, [lib, lists]);
  return (
    <PlaylistChoices
      compact
      rank={rankLists}
      all={all}
      scopeKey={selection ?? ""}
      choose={choose}
      label="Playlists"
      placeholder="Search playlists"
      empty={
        all.length ? "No playlists found" : "Add tracks to a playlist first"
      }
    />
  );
}

export function PlaylistMatch({ view }: { view: PaneView }) {
  const { seed, suggestions, rows, sorting, reasons } = view.tracks;
  const [busy, wait] = useState(false);
  if (!suggestions) return null;
  const clear = (
    <button
      type="button"
      className="bare clearSeed"
      data-id="clear-recommended-playlist"
      aria-label="Clear playlist selection"
      data-hint="Clear playlist selection"
      onClick={() => view.tracks.recommendFor()}
    >
      <Icon name="close" size={14} />
    </button>
  );
  if (!seed)
    return (
      <div className="playlistMatch" role="status">
        Playlist unavailable {clear}
      </div>
    );
  const song = rows[view.index];
  const reason = song && reasons?.get(song.id);
  const add = song && "Add " + shownTitle(displayed(song)) + " to " + seed.name;
  return (
    <div className="playlistMatch" data-agent-secret>
      <button
        type="button"
        className="bare openSeed"
        data-id="open-recommended-playlist"
        data-hint={"Open " + seed.name}
        onClick={() => view.settings.pick(seed.key)}
      >
        <Icon name="playlist" size={15} />
        <b dir="auto">{seed.name}</b>
        {!suggestions.pending && <small>{suggestions.seedCount}</small>}
      </button>
      {clear}
      <span className="matchReason" data-hint={reason}>
        {reason}
      </span>
      {writable(seed) && song && (
        <button
          type="button"
          data-id="add-recommendation"
          aria-label={add}
          data-hint={add}
          disabled={busy || sorting}
          onClick={(e) => {
            if (e.detail > 1) return;
            wait(true);
            void addTracks(seed, [song], "skip")
              .catch(complain)
              .finally(() => wait(false));
          }}
        >
          <Icon name="plus" size={14} /> Add
        </button>
      )}
    </div>
  );
}
