import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { createPortal } from "react-dom";
import { type Library, complain } from "./api";
import { useTextScale } from "./display";
import { Icon } from "./icons";
import type { PaneView } from "./library-pane-model";
import { writable } from "./master-playlist";
import type { Playlist } from "./music";
import { Pop } from "./pop";
import { listIndex, rankLists } from "./quick-search";
import { addTracks } from "./track-selection";
import { shownTitle } from "./track-columns";
import "./playlist-target.css";

export type PlaylistChoice = {
  lib: Library;
  lists: ReadonlyMap<string, Playlist>;
  active: boolean;
  choose: (key: string) => void;
};

export function PlaylistTarget({ lib, lists, active, choose }: PlaylistChoice) {
  const [open, show] = useState(false);
  if (!lists.size && !active) return null;
  const title = "Find tracks for a playlist";
  return (
    <>
      <button
        className="playlistTarget"
        aria-label={title}
        aria-haspopup="dialog"
        aria-pressed={active}
        data-id="playlist-target"
        data-hint={title}
        onClick={() => show(true)}
      >
        <Icon name="playlist" size={15} />
        <span>Playlist</span>
      </button>
      {open &&
        createPortal(
          <Pop title={title} close={() => show(false)}>
            <ChoosePlaylist
              lib={lib}
              lists={lists}
              choose={(key) => {
                show(false);
                choose(key);
              }}
            />
          </Pop>,
          document.body,
        )}
    </>
  );
}

type Picker = Omit<PlaylistChoice, "active">;
function ChoosePlaylist({ lib, lists, choose }: Picker) {
  // Use the same titles, source names, folders and search order as Ctrl+K.
  const all = useMemo(
    () => listIndex(lib, []).filter((row) => lists.get(row.key)?.ids.length),
    [lib, lists],
  );
  const [query, search] = useState("");
  const found = useMemo(() => rankLists(all, query), [all, query]);
  const id = useId();
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => field.current?.focus(), []);
  const list = useRef<HTMLDivElement>(null);
  const [current, select] = useState(0);
  const [top, scroll] = useState(0);
  const height = Math.ceil(useTextScale() * 38);
  const first = Math.max(0, top - 3);
  const index = Math.min(current, found.length - 1);
  function move(row: number) {
    const next = Math.min(Math.max(row, 0), found.length - 1);
    select(Math.max(0, next));
    const el = list.current!;
    const at = next * height;
    if (at < el.scrollTop) el.scrollTop = at;
    else if (at + height > el.scrollTop + el.clientHeight)
      el.scrollTop = at + height - el.clientHeight;
  }
  function keys(e: KeyboardEvent<HTMLInputElement>) {
    if (e.nativeEvent.isComposing || !found.length) return;
    if (e.key === "Enter") choose(found[index].key);
    else if (e.key === "ArrowDown") move(index + 1);
    else if (e.key === "ArrowUp") move(index - 1);
    else return;
    e.preventDefault();
  }
  return (
    <div className="playlistChoices">
      <label>
        <Icon name="search" size={16} />
        <input
          ref={field}
          type="text"
          placeholder="Search playlists"
          aria-label="Search playlists"
          role="combobox"
          aria-expanded="true"
          aria-autocomplete="list"
          aria-controls={id}
          aria-activedescendant={found[index] ? id + "-" + index : undefined}
          value={query}
          onChange={(e) => {
            search(e.currentTarget.value);
            move(0);
            scroll(0);
          }}
          onKeyDown={keys}
        />
      </label>
      <div
        id={id}
        role="listbox"
        aria-label="Playlists"
        ref={list}
        style={{ height: Math.min(9, Math.max(1, all.length)) * height }}
        onScroll={(e) => scroll(Math.floor(e.currentTarget.scrollTop / height))}
      >
        {found.length ? (
          <div
            style={{
              height: found.length * height,
              paddingTop: first * height,
            }}
          >
            {found.slice(first, first + 16).map((row, n) => (
              <button
                type="button"
                role="option"
                id={id + "-" + (first + n)}
                key={row.key}
                className="bare"
                aria-selected={first + n === index}
                aria-posinset={first + n + 1}
                aria-setsize={found.length}
                tabIndex={-1}
                style={{ height }}
                data-agent-secret
                data-hint={row.place + " · " + row.name}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => choose(row.key)}
              >
                <Icon name="playlist" size={16} />
                <span>
                  <b dir="auto">{row.name}</b>
                  <small>{row.place}</small>
                </span>
                <small>{lists.get(row.key)?.ids.length}</small>
              </button>
            ))}
          </div>
        ) : (
          <p role="status">
            {all.length
              ? "No playlists found"
              : "Add tracks to a playlist first"}
          </p>
        )}
      </div>
    </div>
  );
}

export function PlaylistMatch({ view }: { view: PaneView }) {
  const { seed, suggestions, rows, sorting, reasons } = view.tracks;
  const [busy, wait] = useState(false);
  if (!suggestions) return null;
  if (!seed)
    return (
      <div className="playlistMatch" role="status">
        Playlist unavailable
      </div>
    );
  const song = rows[view.index];
  const reason = song && reasons?.get(song.id);
  const add = song && "Add " + shownTitle(song) + " to " + seed.name;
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
