import { creditOf } from "./display-credits";
import { CheckRelease } from "./check-release";
import { chooseVault, dismissShare } from "./vault-state";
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
import { sourceAccess } from "./playable-sources";
import { ShareTrackButton } from "./share-track";
import { offline } from "./computers";
import { addTracks, removeRows } from "./track-selection";
import { OpenTags } from "./tag-review";
import { OpenTrackTags } from "./track-tag-editor";
import { taggable } from "./track-tags";
import { Analysis } from "./waiting-tempo";
import { canReanalyze, canRevealTrack, reanalysisStatus } from "./reanalysis";
import { queueKey } from "./smart-load";
import { confirmAdditions } from "./playlist-duplicates";
import { useState, type ReactNode, useContext } from "react";
import {
  songMap,
  letter,
  cssSide,
  send,
  show,
  complain,
  type Song,
  type Library,
  type DeckSlots,
  type Side,
} from "./api";
import { browserMusic } from "./browser-music";
import { tracksFor } from "./library-tracks";
import { downloadable, openStore, OpenBeatport, info } from "./beatport";
import { savedChoice, suggestedId } from "./beatport-choice";
import type { Point } from "./crate";
import { saveAddition } from "./track-drag";
import { supplied } from "./elsewhere";
import { withAdditions } from "./playlist-additions";
import { playlistTracks } from "./library-notes";
import { exactId, rowSource, selectedEpoch } from "./rekordbox";
import { practiceLists } from "./demo-library";
import { links, type Playlist } from "./music";
import { Icon } from "./icons";
import { OpenSampler } from "./sample-editor";
import { providerReference } from "./deck-drop";
import { Flyout, PlaylistPicker } from "./library-menus";

export { Columns, ListEdit, type EditList } from "./library-menus";
export { SourceTree } from "./library-source-tree";

export { folder } from "./library-tracks";
const catalogCache = new WeakMap<Library, ReturnType<typeof buildIndex>>();
export function libraryIndex(lib: Library) {
  let index = catalogCache.get(lib);
  if (!index) {
    index = buildIndex(lib);
    catalogCache.set(lib, index);
  }
  return index;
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
  /** Above the title. */
  lead?: ReactNode;
  deckAction?: ReactNode;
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

function loadButtons({
  sides,
  can,
  put,
  song,
  close,
  deckAction,
}: TrackActions) {
  const load = (i: Side) => ({
    "data-load": i,
    disabled: !can[i],
    onClick: () => {
      put(i, song);
      close();
    },
  });
  // The menu of a deck has more to hold and keeps these on one line.
  if (deckAction)
    return (
      <div className="deckPick" role="group" aria-label="Load on deck">
        <Icon name="plus" size={14} />
        <span>Load on</span>
        {sides.map((i) => (
          <button
            type="button"
            key={i}
            className={cssSide(i)}
            aria-label={"Load on deck " + letter(i)}
            {...load(i)}
          >
            {letter(i)}
          </button>
        ))}
      </div>
    );
  return sides.map((i) => (
    <button key={i} className={"bare " + cssSide(i)} {...load(i)}>
      <b>{letter(i)}</b>Load on deck {letter(i)}
    </button>
  ));
}

function sharedActions(actions: TrackActions, remote: RoomSource) {
  const { at, song, close } = actions;
  return (
    <Flyout at={at} label="Shared track actions" close={close}>
      <div className="trackOptions">
        <strong>{creditOf(song).title}</strong>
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
        {actions.lead}
        <strong>{creditOf(song).title}</strong>
        {actions.deckAction}
        {issue && <small>{issue}</small>}
        <TrackVisibility {...actions} />
        {!issue && loadButtons(actions)}
        {!issue && !actions.bulk && (
          <ShareTrackButton song={song} close={close} />
        )}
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

function Reanalyze({ song, close }: Pick<TrackActions, "song" | "close">) {
  const analysis = useContext(Analysis);
  const queued = !!analysis?.requested?.has(song.id);
  const status = reanalysisStatus(
    song,
    queued,
    analysis?.now === song.id,
    !!analysis?.paused,
  );
  return (
    <>
      {status && <small role="status">{status}</small>}
      <button
        type="button"
        className="bare"
        data-id="reanalyze-track"
        data-hint="Check the beatgrid and key again. Keeps your edits, cues and any playing deck unchanged."
        disabled={queued}
        onClick={() => {
          close();
          void send<string>("analysis", { action: "reanalyze", id: song.id })
            .then(show)
            .catch(complain);
        }}
      >
        <Icon name="waves" size={14} />
        Reanalyze
      </button>
    </>
  );
}

function fileTools({ song, lib, bulk, close }: TrackActions) {
  if (bulk || browserMusic.selectaFiles) return;
  return (
    <>
      {canReanalyze(song, lib) && <Reanalyze song={song} close={close} />}
      {canRevealTrack(song, lib) && (
        <button
          type="button"
          className="bare"
          data-id="reveal-track"
          onClick={() => {
            close();
            const id = song.nativeRow ?? song.id;
            void send("reveal_track", {
              id,
              epoch: selectedEpoch(lib, id),
            }).catch(complain);
          }}
        >
          <Icon name="folder" size={14} /> Show in File Explorer
        </button>
      )}
    </>
  );
}

function trackTools(actions: TrackActions) {
  const { song, bulk, put, close, reviewTags, editTrackTags, lists } = actions;
  const selected = bulk ?? [song];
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
      {editTrackTags && selected.every(taggable) && (
        <button
          type="button"
          className="bare"
          data-id="tag-tracks"
          onClick={() => {
            close();
            editTrackTags(selected);
          }}
        >
          <Icon name="tag" size={14} />{" "}
          {bulk ? "Tag selected tracks…" : "Tags…"}
        </button>
      )}
      {reviewTags && !selected.some((t) => t.remote || t.unavailable) && (
        <button
          type="button"
          className="bare"
          onClick={() => {
            close();
            reviewTags([...new Map(selected.map((t) => [t.id, t])).values()]);
          }}
        >
          <Icon name="text" size={14} />
          {bulk ? "Review track info…" : "Edit track info…"}
        </button>
      )}
      {fileTools(actions)}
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
              selected,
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
      {(song.privateList || song.privateTrack) && (
        <small className="lockReason">
          {song.lockReason ||
            (song.privateList
              ? "Protected by a private playlist"
              : "Private track")}
        </small>
      )}
    </>
  );
}

function trackDetails(actions: TrackActions, removeRow: ReactNode) {
  const { song, playlist, occurrence, openBeatport, close } = actions;
  const listing = savedChoice(localStorage, song);
  const storeId = suggestedId(song, listing);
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
      {storeId && (
        <button
          className="bare"
          onClick={() => {
            close();
            openStore(storeId);
          }}
        >
          <Icon name="disc" size={14} />
          {listing || song.beatport
            ? "Open in Beatport"
            : "Open suggested Beatport link"}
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
      {downloadable(song) && loadButtons(actions)}
      {song.unavailable ? (
        <p role="status">{song.unavailable}</p>
      ) : (
        availableTrack(actions)
      )}
      {removeRow}
    </>
  );
}

function hiddenActions(actions: TrackActions) {
  const { song, at, close, bulk } = actions;
  return (
    <Flyout at={at} label="Track actions" close={close}>
      <div className="trackOptions">
        <strong>{bulk ? bulk.length + " tracks" : creditOf(song).title}</strong>
        <TrackVisibility {...actions} />
      </div>
    </Flyout>
  );
}

/** Only the owner can put it back, so ask once. Shift skips that. */
function DismissShare({ song, close }: Pick<TrackActions, "song" | "close">) {
  const [asked, ask] = useState(false);
  const { vaultShare } = song;
  if (!vaultShare) return null;
  return (
    <button
      type="button"
      className={asked ? "bare bad" : "bare"}
      data-id="dismiss-share"
      onClick={(e) => {
        if (!asked && !e.shiftKey) return ask(true);
        close();
        void dismissShare(vaultShare).catch(complain);
      }}
    >
      <Icon name="minus" size={14} />
      {asked ? "Click again to remove" : "Remove from Shared tracks"}
    </button>
  );
}

function vaultActions(actions: TrackActions, downloads: string[]) {
  const { at, close, bulk, song } = actions;
  return (
    <Flyout at={at} label="Vault track actions" close={close}>
      <div className="trackOptions">
        {actions.lead}
        <strong>{bulk ? bulk.length + " tracks" : creditOf(song).title}</strong>
        {actions.deckAction}
        <TrackVisibility {...actions} />
        {!bulk && loadButtons(actions)}
        {playlistPicker(actions)}
        {!bulk && <ShareTrackButton song={song} close={close} />}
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
        {!bulk && <CheckRelease song={song} close={close} />}
        {!bulk && <DismissShare song={song} close={close} />}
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
    (bulk ?? [song]).some((t) => sourceAccess(t).canKeep) && (
      <button
        type="button"
        className="bare"
        data-id="keep-tracks"
        disabled={!bulk && song.vaulted}
        onClick={() => {
          close();
          keepInVault({
            name: bulk
              ? bulk.filter((t) => sourceAccess(t).canKeep).length + " tracks"
              : song.title,
            ids: (bulk ?? [song])
              .filter((t) => sourceAccess(t).canKeep)
              .map((t) => t.id),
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
        {actions.lead}
        <strong>{bulk ? bulk.length + " tracks" : creditOf(song).title}</strong>
        {actions.deckAction}
        {sharedPlaylistPicker(actions)}
        {trackTools(actions)}
        <TrackVisibility {...actions} />
        {keepTracksButton(actions, keepInVault)}
        {!bulk && <ShareTrackButton song={song} close={close} />}
        {!song.unavailable && !song.remote && playlistPicker(actions)}
        {!bulk && trackDetails(actions, removeRow)}
        {!bulk && <DismissShare song={song} close={close} />}
      </div>
    </Flyout>
  );
}
