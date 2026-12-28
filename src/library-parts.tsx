import { CheckRelease } from "./check-release";
import { chooseVault } from "./vault-state";
import { borrowedCopy } from "./room-copies";
import { localStorage } from "./window-storage.ts";
import { TrackVisibility } from "./track-visibility";
import { useVaultPicker } from "./selecta-account";
import { useVisibleSides } from "./deck-count";
import { sharedPreview, sharedDownload } from "./sharing";
import {
  contribute,
  canContribute,
  SharedRowActions,
} from "./collaborative-playlist";
export { contribute };
import type { RoomSource } from "./shared-browser";
import { isComputer } from "./computer-rows";
import { offline } from "./computers";
import { addTracks, removeRows } from "./track-selection";
import { OpenTags } from "./tag-review";
import { OpenTrackTags } from "./track-tag-editor";
import { taggable } from "./track-tags";
import { queueKey } from "./smart-load";
import { confirmAdditions } from "./playlist-duplicates";
import { useState, type ReactNode, useContext } from "react";
import {
  songMap,
  letter,
  cssSide,
  send,
  complain,
  type Song,
  type Library,
  type DeckSlots,
  type Side,
} from "./api";
import { browserMusic } from "./browser-music";
import { recordingCopies, recordingStats } from "./recording-copies";
import { callBP, OpenBeatport, info } from "./beatport";
import type { Point } from "./crate";
import { saveAddition } from "./track-drag";
import { supplied } from "./elsewhere";
import { withAdditions } from "./playlist-additions";
import { playlistTracks } from "./library-notes";
import { folderTree } from "./folder-tree";
import { exactId, rowSource } from "./rekordbox";
import { practiceLists } from "./demo-library";
import { links, type Playlist } from "./music";
import { Icon } from "./icons";
import { OpenSampler } from "./sample-editor";
import { elsewhere, providerReference } from "./deck-drop";
import { Flyout, PlaylistPicker } from "./library-menus";

export { Columns, ListEdit, type EditList } from "./library-menus";
export { SourceTree } from "./library-source-tree";

export const folder = (path: string) => path.replace(/[/\\][^/\\]+$/, "");
const catalogCache = new WeakMap<Library, ReturnType<typeof buildIndex>>();
export function libraryIndex(lib: Library) {
  let index = catalogCache.get(lib);
  if (!index) {
    index = buildIndex(lib);
    catalogCache.set(lib, index);
  }
  return index;
}
// Playlist edits keep the same song objects. Do not walk every path and
// compare recording metadata again just to move one playlist row.
const trackIndexes = new WeakMap<Song[], ReturnType<typeof buildTracks>>();
function buildTracks({
  songs,
  demos,
  practice,
  catalog,
  recording_matches,
}: Library) {
  const roots = catalog?.beatport?.roots;
  const copies = recordingCopies(
    songs.filter((t) => !elsewhere(t)),
    recording_matches,
  );
  const stats = recordingStats(copies, catalog?.replaced);
  const rows = stats.rows(songs);
  const builtIn = new Set([...demos, ...(practice ?? [])]);
  const local = rows.filter(
    (t) => !builtIn.has(t.id) && !t.unavailable && !t.remote,
  );
  const added = browserMusic.selectaFiles
    ? local.flatMap(({ path }) => path.match(/^[^/]+(?=\/)/)?.[0] ?? [])
    : roots;
  return {
    demos,
    practice,
    roots,
    builtIn,
    local,
    stats,
    rows,
    replaced: catalog?.replaced,
    copies,
    recording_matches,
    tree: folderTree(
      local,
      [...new Set(added)].filter((name) => name !== "Added files"),
    ),
    folders: [...new Set(local.map((t) => folder(t.path)))].sort(),
  };
}
function tracksFor(lib: Library) {
  const cached = trackIndexes.get(lib.songs);
  if (
    cached &&
    cached.demos === lib.demos &&
    cached.practice === lib.practice &&
    cached.recording_matches === lib.recording_matches &&
    cached.replaced === lib.catalog?.replaced &&
    cached.roots === lib.catalog?.beatport?.roots
  )
    return cached;
  const tracks = buildTracks(lib);
  trackIndexes.set(lib.songs, tracks);
  return tracks;
}
function buildIndex(lib: Library) {
  const { stats, rows, copies, builtIn, local, tree, folders } = tracksFor(lib);
  const items = songMap(rows);
  const sources = links(lib.catalog);
  const layers = new Map(
    lib.catalog?.additions
      ?.filter(
        (l) =>
          l.source === null ||
          sources.some(({ link }) => link.file === l.source),
      )
      .map((l) => [l.key, l]),
  );
  const practice = practiceLists(lib).map((l) => withAdditions(l, layers));
  const lists = [
    ...practice,
    ...(lib.beatport?.lists ?? []).map((l) => withAdditions(l, layers)),
    ...(lib.catalog?.playlists ?? []),
    ...sources.flatMap(({ link }) =>
      link.lists.map((l) => withAdditions(l, layers, link)),
    ),
  ];
  const byList = new Map(lists.map((l) => [l.key, l]));
  return {
    items,
    copyGroups: copies.groups,
    recordingId: stats.recordingId,
    folders,
    tree,
    byList,
    practice,
    hasSource(source: string) {
      return sources.some(
        ({ key }) =>
          source === key ||
          source === key + "-missing" ||
          (key === "xml" && source === "missing"),
      );
    },
    pick(source: string): Song[] {
      if (source === "all") return stats.all;
      if (source === "local") return local;
      if (source === "beatport") return stats.rows(lib.beatport?.tracks ?? []);
      for (const { key, link } of sources) {
        const missing =
          source === (key === "xml" ? "missing" : key + "-missing");
        if (source === key || missing)
          return rows.filter(
            (t) =>
              (!missing || t.unavailable) &&
              (link.items[t.id] || rowSource(t.id) === key),
          );
      }
      if (source === "demo") return rows.filter((t) => builtIn.has(t.id));
      const list = byList.get(source);
      return list ? playlistTracks(list, items) : tree.pick(source);
    },
  };
}

type TrackProps = {
  room?: Map<string, RoomSource>;
  at: Point;
  occurrence?: number;
  bulk?: Song[];
  playlist?: Playlist;
  song: Song;
  close: () => void;
  lib: Library;
  source: string;
  rename: (id: string) => void;
  put: (i: Side | undefined, t: Song) => void;
  can: DeckSlots<boolean>;
};

function useTrackActions(props: TrackProps) {
  const { song: row, lib } = props;
  const song = supplied(row);
  const sides = useVisibleSides();
  const editSample = useContext(OpenSampler);
  const reviewTags = useContext(OpenTags);
  const editTrackTags = useContext(OpenTrackTags);
  const openBeatport = useContext(OpenBeatport);
  const lists = lib.catalog?.playlists ?? [];
  const [query, search] = useState("");
  const [pins, setPins] = useState<string[]>(() => {
    try {
      const saved = JSON.parse(
        localStorage.getItem("selecta-playlist-pins") ?? "[]",
      );
      return Array.isArray(saved)
        ? saved.filter((x) => typeof x === "string")
        : [];
    } catch {
      return [];
    }
  });

  return {
    ...props,
    row,
    song,
    sides,
    editSample,
    reviewTags,
    editTrackTags,
    openBeatport,
    lists,
    query,
    search,
    pins,
    setPins,
  };
}
type TrackActions = ReturnType<typeof useTrackActions>;

function loadButtons({ sides, can, put, song, close }: TrackActions) {
  return sides.map((i) => (
    <button
      key={i}
      data-load={i}
      className={"bare " + cssSide(i)}
      disabled={!can[i]}
      onClick={() => {
        put(i, song);
        close();
      }}
    >
      <b>{letter(i)}</b>Load on deck {letter(i)}
    </button>
  ));
}

function sharedActions(actions: TrackActions, remote: RoomSource) {
  const { at, song, close } = actions;
  return (
    <Flyout at={at} label="Shared track actions" close={close}>
      <div className="trackOptions">
        <strong>{song.title}</strong>
        <small>
          {remote.title} · {remote.name}
        </small>
        <TrackVisibility {...actions} />
        {remote.preview && song.remote && song.supplier !== "" && (
          <button
            className="bare"
            data-id="shared-preview"
            onClick={() => {
              close();
              void sharedPreview(song.supplier || remote.owner, song.id).catch(
                complain,
              );
            }}
          >
            Preview
          </button>
        )}
        {remote.dj && !song.unavailable && loadButtons(actions)}
        {remote.download && song.supplier === undefined && (
          <button
            className="bare"
            data-id="shared-download"
            onClick={() => {
              close();
              void sharedDownload(remote.owner, song.id).catch(complain);
            }}
          >
            Download
          </button>
        )}
        {sharedPlaylistPicker(actions)}
        <SharedRowActions
          crate={remote}
          song={song}
          bulk={actions.bulk}
          close={close}
        />
        {!remote.preview &&
          !remote.dj &&
          !remote.download &&
          !remote.organize && <small>Browse only</small>}
      </div>
    </Flyout>
  );
}

function removeOccurrence(
  { occurrence, row, close }: TrackActions,
  current: Playlist | undefined,
) {
  return (
    current &&
    occurrence != null &&
    occurrence >= 0 && (
      <button
        data-id="remove-from-list"
        className="bare"
        onClick={() => {
          close();
          void removeRows(current, [[occurrence, row.id]]).catch(complain);
        }}
      >
        <Icon name="minus" size={14} />
        Remove this row
      </button>
    )
  );
}

function computerActions(actions: TrackActions, removeRow: ReactNode) {
  const { song, at, close } = actions;
  const issue = song.unavailable || offline(song.id);
  return (
    <Flyout at={at} label="Track actions" close={close}>
      <div className="trackOptions">
        <strong>{song.title}</strong>
        {issue && <small>{issue}</small>}
        <TrackVisibility {...actions} />
        {!issue && loadButtons(actions)}
        {removeRow}
      </div>
    </Flyout>
  );
}

function sharedPlaylistPicker({ room, bulk, song, close }: TrackActions) {
  const contributions = room
    ? [...room.values()].filter(
        (c) => canContribute(c, bulk ?? [song]) && !c.tracks.includes(song),
      )
    : [];
  if (!contributions.length) return null;
  return (
    <PlaylistPicker label="Add to a shared playlist">
      <div className="playlistMatches">
        {contributions.map((crate) => (
          <div key={crate.source}>
            <button
              className="bare"
              data-contribute={crate.source}
              onClick={() => {
                close();
                void contribute(crate, bulk ?? [song]).catch(complain);
              }}
            >
              <Icon name="people" size={14} />
              <span>
                {crate.title} · {crate.name}
              </span>
            </button>
          </div>
        ))}
      </div>
    </PlaylistPicker>
  );
}

function trackTools({
  song,
  bulk,
  put,
  close,
  reviewTags,
  editTrackTags,
  lists,
}: TrackActions) {
  return (
    <>
      {!bulk &&
        song.unavailable &&
        providerReference(song.id) &&
        !browserMusic.selectaFiles && (
          <button
            className="bare"
            onClick={() => {
              close();
              put(undefined, song);
            }}
          >
            <Icon name="folder" size={15} /> Link local audio…
          </button>
        )}
      {editTrackTags && (bulk ?? [song]).every(taggable) && (
        <button
          type="button"
          className="bare"
          data-id="tag-tracks"
          onClick={() => {
            close();
            editTrackTags(bulk ?? [song]);
          }}
        >
          <Icon name="tag" size={14} />{" "}
          {bulk ? "Tag selected tracks…" : "Tags…"}
        </button>
      )}
      {reviewTags &&
        !(bulk ?? [song]).some((t) => t.remote || t.unavailable) && (
          <button
            type="button"
            className="bare"
            onClick={() => {
              close();
              reviewTags([
                ...new Map((bulk ?? [song]).map((t) => [t.id, t])).values(),
              ]);
            }}
          >
            <Icon name="text" size={14} />
            {bulk ? "Review track info…" : "Edit track info…"}
          </button>
        )}
      {!song.unavailable && !song.remote && (
        <button
          type="button"
          className="bare"
          data-id="enqueue-tracks"
          onClick={() => {
            close();
            void addTracks(
              lists.find((l) => l.key === queueKey) ?? {
                key: queueKey,
                name: "Play queue",
                folder: [],
                ids: [],
              },
              bulk ?? [song],
            ).catch(complain);
          }}
        >
          <Icon name="plus" size={14} />
          Add to queue
        </button>
      )}
    </>
  );
}

function playlistPicker({
  song,
  bulk,
  lists,
  query,
  search,
  pins,
  setPins,
  row,
  close,
  rename,
}: TrackActions) {
  const matches = lists
    .filter((l) => l.name.toLowerCase().includes(query.trim().toLowerCase()))
    .sort(
      (a, b) => Number(pins.includes(b.key)) - Number(pins.includes(a.key)),
    );
  const pick = (list: Playlist) => {
    close();
    if (bulk) {
      void addTracks(list, bulk).catch(complain);
      return;
    }
    void exactId(row.id)
      .then(async (id) => {
        if (!(await confirmAdditions(list, [id], song.id)).length) return;
        await send("playlist", {
          action: "place",
          key: list.key,
          id,
          allow_duplicates: list.ids.includes(id),
        });
      })
      .catch(complain);
  };

  return (
    <PlaylistPicker label="Add to playlists">
      <input
        type="search"
        placeholder="Search playlists"
        aria-label="Search playlists to add to"
        value={query}
        onChange={(e) => search(e.currentTarget.value)}
      />
      <div className="playlistMatches">
        {matches.map((l) => {
          const pinned = pins.includes(l.key);
          return (
            <div key={l.key}>
              <button className="bare" data-add={l.key} onClick={() => pick(l)}>
                <Icon
                  name={l.ids.includes(song.id) ? "check" : "playlist"}
                  size={14}
                />
                <span>{l.name}</span>
              </button>
              <button
                className="bare"
                aria-pressed={pinned}
                aria-label={(pinned ? "Unpin " : "Pin ") + l.name}
                onClick={() => {
                  const next = pinned
                    ? pins.filter((k) => k !== l.key)
                    : [...pins, l.key];
                  setPins(next);
                  try {
                    localStorage.setItem(
                      "selecta-playlist-pins",
                      JSON.stringify(next),
                    );
                  } catch {
                    complain("Could not save playlist pins");
                  }
                }}
              >
                <Icon name="pin" size={14} />
              </button>
            </div>
          );
        })}
        {!matches.length && <small>No playlists found</small>}
      </div>
      {!bulk && (
        <button className="bare" onClick={() => rename(song.id)}>
          <Icon name="plus" size={14} />
          New playlist…
        </button>
      )}
    </PlaylistPicker>
  );
}

function availableTrack(actions: TrackActions) {
  const { song, row, editSample, close } = actions;
  const privacy = (lock: boolean) =>
    exactId(song.id)
      .then((id) => send("privacy", { id, private: lock }))
      .then(close)
      .catch(complain);
  const copy = borrowedCopy(song);
  return (
    <>
      {copy && <small>Shared by {copy.name}</small>}
      {loadButtons(actions)}
      {editSample && !song.remote && (
        <button
          className="bare"
          data-id="sample-track"
          onClick={() => {
            editSample({ id: song.id });
            close();
          }}
        >
          <Icon name="pads" size={14} />
          Open in sampler
        </button>
      )}
      {!row.unavailable && (!song.inheritedLock || song.privateList) && (
        <button
          className="bare"
          data-id="private-track"
          data-hint={
            song.privateTrack
              ? "Unlock this file only. Private playlists still protect their tracks."
              : "Protect this track and exact audio copies from browsing and automatic room previews."
          }
          onClick={() => privacy(!song.privateTrack)}
        >
          <Icon name={song.privateTrack ? "unlock" : "lock"} />
          {song.privateTrack ? "Remove track lock" : "Keep track private"}
        </button>
      )}
      {!row.unavailable && song.inheritedLock && (
        <button
          className="bare"
          data-id={song.privateList ? "unlock-version" : "private-track"}
          data-hint="This version inherited a lock. Unlock only this file for sharing and previews. Other copies stay protected."
          onClick={() => privacy(false)}
        >
          <Icon name="unlock" />
          Unlock this version
        </button>
      )}
      {song.privateList && <small>Protected by a private playlist</small>}
    </>
  );
}

function trackDetails(actions: TrackActions, removeRow: ReactNode) {
  const { song, playlist, occurrence, openBeatport, close } = actions;
  return (
    <>
      {playlist?.overlay &&
        occurrence != null &&
        playlist.overlay.placed.get(occurrence)?.id === song.id && (
          <button
            data-id="remove-addition"
            className="bare"
            onClick={() =>
              void saveAddition(playlist, song.id, occurrence, "remove")
                .then(close)
                .catch(complain)
            }
          >
            <Icon name="minus" size={14} />
            Remove local addition
          </button>
        )}
      {song.beatport && /^[1-9]\d{0,9}$/.test(song.beatport.id) && (
        <button
          className="bare"
          onClick={() => {
            const id = song.beatport!.id;
            close();
            if (browserMusic.selectaFiles)
              window.open(
                "https://www.beatport.com/track/-/" + id,
                "_blank",
                "noopener,noreferrer",
              );
            else
              void callBP("open", { page: "store", track: id }).catch(complain);
          }}
        >
          <Icon name="disc" size={14} />
          Open in Beatport
        </button>
      )}
      {song.beatport && openBeatport && (
        <button
          className="bare bpItemAction"
          data-id="bp-copy-action"
          onClick={() => {
            close();
            openBeatport({ track: song.beatport!.id, item: info(song) });
          }}
        >
          <Icon name={song.unavailable ? "update" : "disc"} size={15} />
          {song.unavailable ? "Find a local copy…" : "Beatport source…"}
        </button>
      )}
      {song.unavailable ? (
        <p role="status">{song.unavailable}</p>
      ) : (
        availableTrack(actions)
      )}
      {removeRow}
      {song.source && (
        <details>
          <summary>Source metadata</summary>
          <dl>
            {Object.entries(song.source.fields).map(([k, v]) => (
              <div key={k}>
                <dt>{k}</dt>
                <dd>{v}</dd>
              </div>
            ))}
          </dl>
        </details>
      )}
    </>
  );
}

function hiddenActions(actions: TrackActions) {
  const { song, at, close, bulk } = actions;
  return (
    <Flyout at={at} label="Track actions" close={close}>
      <div className="trackOptions">
        <strong>{bulk ? bulk.length + " tracks" : song.title}</strong>
        <TrackVisibility {...actions} />
      </div>
    </Flyout>
  );
}

function vaultActions(
  { at, close, bulk, song }: TrackActions,
  downloads: string[],
) {
  return (
    <Flyout at={at} label="Vault track actions" close={close}>
      <div className="trackOptions">
        <strong>{bulk ? bulk.length + " tracks" : song.title}</strong>
        <button
          type="button"
          className="bare"
          data-id="vault-download-selected"
          onClick={() => {
            close();
            void chooseVault({ downloads, paused: false }).catch(complain);
          }}
        >
          <Icon name="update" size={14} />
          Keep {downloads.length > 1 ? downloads.length + " tracks " : ""}on
          this computer
        </button>
        {!bulk && song.vaultFile && <CheckRelease song={song} close={close} />}
      </div>
    </Flyout>
  );
}

function keepTracksButton(
  { bulk, song, close }: TrackActions,
  keepInVault: ReturnType<typeof useVaultPicker>,
) {
  return (
    keepInVault &&
    (bulk ?? [song]).some((t) => !t.unavailable && !t.remote) && (
      <button
        type="button"
        className="bare"
        data-id="keep-tracks"
        disabled={!bulk && song.vaulted}
        onClick={() => {
          close();
          keepInVault({
            name: bulk ? bulk.length + " tracks" : song.title,
            ids: (bulk ?? [song]).map((t) => t.id),
          });
        }}
      >
        <Icon name="cloud" size={14} />
        {!bulk && song.vaulted ? "In your vault" : "Keep in my vault…"}
      </button>
    )
  );
}

export function TrackOptions(props: TrackProps) {
  const actions = useTrackActions(props);
  const keepInVault = useVaultPicker();
  const { song, at, source, bulk, room, close, lists } = actions;
  const remote = room?.get(source);

  if (source === "hidden") return hiddenActions(actions);
  if (remote) return sharedActions(actions, remote);
  const current = lists.find((l) => l.key === source);
  const downloads = (bulk ?? [song]).flatMap((t) =>
    t.vaultEntry ? [t.vaultEntry] : [],
  );
  if (downloads.length) return vaultActions(actions, downloads);

  const removeRow = removeOccurrence(actions, current);
  if (isComputer(song.id)) return computerActions(actions, removeRow);
  return (
    <Flyout at={at} label="Track actions" close={close}>
      <div className="trackOptions">
        <strong>{bulk ? bulk.length + " tracks" : song.title}</strong>
        {sharedPlaylistPicker(actions)}
        {trackTools(actions)}
        <TrackVisibility {...actions} />
        {keepTracksButton(actions, keepInVault)}
        {!song.unavailable && !song.remote && playlistPicker(actions)}
        {!bulk && trackDetails(actions, removeRow)}
      </div>
    </Flyout>
  );
}
