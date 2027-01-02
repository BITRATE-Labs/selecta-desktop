import { Empty } from "./empty";
import type { ElsewhereList } from "./shared-browser";
import { isComputer } from "./computer-rows";
import { useFavorites } from "./use-hidden";
import { isFavorite } from "./favorite-mix";
import { MixContext } from "./mix-context";
import { queueKey } from "./smart-load";
import {
  useContext,
  type DragEvent,
  type ReactElement,
  type ReactNode,
} from "react";
import { FaceOf } from "./friend-face";
import { send, complain } from "./api";
import { browserMusic } from "./browser-music";
import { notCached } from "./beatport";
import { here, type Point } from "./crate";
import {
  acceptsPlaylist,
  grabCrate,
  acceptPlaylistCopy,
  draggedSongs,
  movingRow,
  placeTrack,
  refused,
} from "./track-drag";
import { contribute, canContribute } from "./collaborative-playlist";
import { startRowDrag } from "./row-drag";
import { SourceMark } from "./source-marks";
import { SourcePicture } from "./source-row";
import { Icon, type Glyph } from "./icons";
import { openCloudPlaylists } from "./selecta-account";
import { hint as card } from "./deck-hints";
import type { SourceTreeModel } from "./library-source-tree";

const playlistDrag = "application/x-selecta-playlist";
export const moveTo = (key: string, group: string) =>
  send("playlist", { action: "folder_move", key, group });

type Entry = SourceTreeModel["view"]["entries"][number];

function sourceHint(
  name: string,
  whose: { name: string } | undefined,
  hint?: string,
) {
  return hint || whose
    ? card(name, [whose?.name, hint].filter(Boolean).join(" · "))
    : {};
}

function roomAccess(c: ElsewhereList) {
  return [
    c.preview && "Preview",
    c.dj && "Load on decks",
    c.download && "Download",
    c.contribute && "Add tracks",
    c.organize && "Reorder & remove",
  ]
    .filter(Boolean)
    .join(" · ");
}

export function SourceRows({ tree }: { tree: SourceTreeModel }) {
  const {
    byList,
    view,
    source,
    lib,
    openBeatport,
    select,
    query,
    marked,
    menuAt,
    groupOf,
    sameName,
    reorderPlaylist,
    setAllAt,
    farAt,
    groupAt,
    xml,
    controls,
  } = tree;
  const favorites = useFavorites(lib);
  const { groups: mixes } = useContext(MixContext);
  function dropGroup(group: string) {
    return {
      onDragOver: (e: DragEvent) => {
        if (!e.dataTransfer.types.includes(playlistDrag)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
        e.currentTarget.classList.add("dropping");
      },
      onDragLeave: (e: DragEvent) =>
        e.currentTarget.classList.remove("dropping"),
      onDrop: (e: DragEvent) => {
        e.currentTarget.classList.remove("dropping");
        if (!e.dataTransfer.types.includes(playlistDrag)) return;
        e.preventDefault();
        const key = e.dataTransfer.getData(playlistDrag);
        const list = byList.get(key);
        if (list && key !== queueKey && groupOf(list) !== group)
          void moveTo(key, group).catch(complain);
      },
    };
  }
  const playList = (key: string, kind: "list" | "demo" | "bpSet") => {
    const list = byList.get(key);
    if (!list) return null;
    const local = !list.overlay;
    const cloud = !!lib.catalog?.selecta_links?.[list.key];
    const locked = lib.catalog?.private_lists?.includes(list.key);
    const actions = (at: Point) => {
      if (kind === "bpSet") openBeatport?.({ playlist: key });
      else if (kind === "list") menuAt({ list, at });
    };
    return (
      <div
        key={list.key}
        data-list={list.key}
        draggable={key.startsWith("mine-")}
        onDragStart={(e) => {
          if (!key.startsWith("mine-")) return;
          e.dataTransfer.effectAllowed = "move";
          e.dataTransfer.setData(playlistDrag, key);
        }}
        className={
          "playlistItem " +
          (list.overlay ? "linked " : "") +
          (source === list.key ? "chosen" : "") +
          (notCached(list) ? " notCached" : "")
        }
        onContextMenu={kind !== "demo" ? (e) => actions(here(e)) : undefined}
        onDragOver={(e) => {
          if (
            key.startsWith("mine-") &&
            e.dataTransfer.types.includes(playlistDrag)
          ) {
            e.preventDefault();
            e.dataTransfer.dropEffect = "move";
            const rect = e.currentTarget.getBoundingClientRect();
            e.currentTarget.dataset.insert =
              e.clientY >= rect.top + rect.height / 2 ? "after" : "before";
            return;
          }
          if (acceptsPlaylist(e.dataTransfer, list)) {
            e.preventDefault();
            e.dataTransfer.dropEffect = movingRow(e.dataTransfer, list)
              ? "move"
              : "copy";
            e.currentTarget.classList.add("dropping");
          }
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
            delete e.currentTarget.dataset.insert;
            e.currentTarget.classList.remove("dropping");
          }
        }}
        onDrop={(e) => {
          e.currentTarget.classList.remove("dropping");
          delete e.currentTarget.dataset.insert;
          if (
            key.startsWith("mine-") &&
            e.dataTransfer.types.includes(playlistDrag)
          ) {
            e.preventDefault();
            const rect = e.currentTarget.getBoundingClientRect();
            void reorderPlaylist(
              e.dataTransfer.getData(playlistDrag),
              list,
              e.clientY >= rect.top + rect.height / 2,
            ).catch(complain);
            return;
          }
          if (!acceptsPlaylist(e.dataTransfer, list)) return;
          e.preventDefault();
          void placeTrack(e.dataTransfer, list).catch(complain);
        }}
      >
        {item(
          list.key,
          list.name,
          locked ? "lock" : cloud ? "cloud" : local ? "playlist" : "linkedList",
          [
            list.note,
            list.warning,
            locked && "Private",
            cloud && "Linked to a cloud playlist",
          ]
            .filter(Boolean)
            .join(" · "),
          !!list.overlay?.placed.size,
          !!list.warning && !notCached(list),
          local && sameName(list).length > 1 ? list.from : undefined,
        )}
      </div>
    );
  };

  function selectItem(value: string) {
    if (value === "beatport" && !lib.beatport?.tracks.length && openBeatport)
      openBeatport();
    else {
      view.pickRow(value);
      select(value);
    }
  }
  function item(
    value: string,
    name: string,
    icon: Glyph | ReactElement,
    hint?: string,
    additions = false,
    partial = false,
    computer?: string,
  ) {
    // In a search, whose it is comes with every name.
    const whose = view.whose.get(value);
    return (
      <button
        type="button"
        className="bare"
        data-source={value}
        id={query && value === view.marked ? marked : undefined}
        onContextMenu={
          value === "all" && !browserMusic.selectaFiles
            ? (e) => setAllAt(here(e))
            : undefined
        }
        aria-label={[name, computer, whose?.name].filter(Boolean).join(" · ")}
        key={value}
        aria-pressed={source === value}
        {...sourceHint(name, whose, hint)}
        onClick={() => selectItem(value)}
      >
        {whose ? (
          <SourcePicture source={whose.source} />
        ) : typeof icon === "string" ? (
          <Icon name={icon} size={14} />
        ) : (
          icon
        )}
        <span data-hint-clip>{name}</span>
        {computer && (
          <small className="playlistOrigin" data-hint-clip>
            {computer}
          </small>
        )}
        {whose && <small className="whose">{whose.name}</small>}
        {additions && (
          <span className="listLocal" aria-label="Includes local additions">
            +
          </span>
        )}
        {partial && (
          <span className="listPartial" aria-label="Partly cached">
            <Icon name="warning" size={12} />
          </span>
        )}
      </button>
    );
  }
  // The arrow opens it, the name shows its tracks.
  function branch(
    { key, name, open }: { key: string; name: string; open?: boolean },
    shown: ReactNode,
  ) {
    return (
      <div className="sourceFold">
        <button
          type="button"
          className="bare"
          data-fold={key}
          aria-label={"Contents of " + name}
          aria-expanded={open}
          disabled={open === undefined}
          onClick={() => view.toggle(key, !!open)}
        >
          <Icon name="down" size={13} />
        </button>
        {shown}
      </div>
    );
  }

  function roomRow(row: Extract<Entry, { kind: "room" }>) {
    const c = row.crate;
    const computer = isComputer(c.owner);
    // All tracks of a computer is its library, not a playlist.
    const whole = computer && c.key === "all";

    const access = roomAccess(c);
    return (
      <div
        className={
          "playlistItem " +
          (source === row.key ? "chosen" : "") +
          (c.offline ? " offline" : "")
        }
        onPointerDown={(e) => {
          const place = e.currentTarget;
          if (!whole)
            startRowDrag(
              e.nativeEvent,
              view.viewport.current!,
              (data) => grabCrate(data, c),
              (under) => refused(place, under),
            );
        }}
        onDragOver={(e) => {
          if (computer || !canContribute(c, draggedSongs(e.dataTransfer)))
            return;
          acceptPlaylistCopy(e);
        }}
        onDragLeave={(e) => e.currentTarget.classList.remove("dropping")}
        onDrop={(e) => {
          e.currentTarget.classList.remove("dropping");
          const songs = draggedSongs(e.dataTransfer);
          if (computer || !canContribute(c, songs)) return;
          e.preventDefault();
          void contribute(c, songs).catch(complain);
        }}
        onContextMenu={(e) => !whole && farAt({ crate: c, at: here(e) })}
      >
        {item(
          row.key,
          c.title,
          whole ? "computer" : computer ? "playlist" : "people",
          [!query && c.name, !computer && (access || "Browse only")]
            .filter(Boolean)
            .join(" · "),
        )}
      </div>
    );
  }

  function friendRow({ key, friend }: Extract<Entry, { kind: "friend" }>) {
    const { memberId, displayName, tracks = 0 } = friend;
    return item(
      key,
      displayName,
      <span className="friendMark">
        <FaceOf id={memberId} name={displayName} />
      </span>,
      tracks.toLocaleString() + (tracks === 1 ? " track" : " tracks"),
    );
  }

  function sectionRow(row: Extract<Entry, { kind: "section" }>) {
    const { source } = row;
    const empty = source.key === "you" && !source.count && !tree.groups.length;
    return (
      <button
        type="button"
        className={
          "bare sectionHead" +
          (row.key === view.aimed ? " aimed" : "") +
          (source.offline ? " offline" : "")
        }
        data-section={source.key}
        {...(source.key === "you" ? dropGroup("") : {})}
        aria-label={source.name}
        aria-expanded={empty ? undefined : row.open}
        data-hint={empty ? "Create playlist" : undefined}
        onClick={() =>
          empty
            ? tree.edit({ action: "create" })
            : view.toggle(row.key, row.open)
        }
      >
        <SourcePicture source={source} />
        <span className="sectionName">
          <span data-hint-clip>{source.name}</span>
          <small>
            {source.offline ? "Offline" : source.count?.toLocaleString()}
          </small>
        </span>
        <Icon name={empty ? "plus" : "down"} size={12} />
      </button>
    );
  }

  function branchRow(row: Extract<Entry, { kind: "branch" }>) {
    return (
      <button
        type="button"
        className={
          "bare sourceBranch" +
          (row.key === "practice" ? " practiceLists" : "") +
          (row.key === view.aimed ? " aimed" : "")
        }
        aria-expanded={row.open}
        data-group={row.group?.key}
        onContextMenu={
          row.group
            ? (e) => groupAt({ group: row.group!, at: here(e) })
            : undefined
        }
        {...(row.group ? dropGroup(row.group.key) : {})}
        onClick={() => view.toggle(row.key, row.open)}
      >
        <Icon name="down" size={14} />
        <span data-hint-clip>{row.name}</span>
      </button>
    );
  }
  function beatportRow() {
    return (
      <div
        className={"playlistItem " + (source === "beatport" ? "chosen" : "")}
        onContextMenu={
          openBeatport
            ? (e) => {
                e.preventDefault();
                e.stopPropagation();
                openBeatport();
              }
            : undefined
        }
      >
        {item("beatport", "All Beatport", "library")}
      </div>
    );
  }
  function folderRow(row: Extract<Entry, { kind: "folder" }>) {
    return branch(
      row,
      item(
        row.key,
        row.place ? row.name + " · " + row.place : row.name,
        "folder",
        row.key,
      ),
    );
  }
  function historyRow(row: Extract<Entry, { kind: "history" }>) {
    return item(
      row.key,
      row.name,
      row.key.startsWith("set:") ? "check" : "clock",
    );
  }
  function render(row: (typeof view.entries)[number]) {
    switch (row.kind) {
      case "history":
        return historyRow(row);
      case "room":
        return roomRow(row);
      case "friend":
        return friendRow(row);
      case "section":
        return sectionRow(row);
      case "branch":
        return branchRow(row);
      case "list":
      case "demo":
      case "bpSet":
        return playList(row.key, row.kind);
      case "beatport":
        return beatportRow();
      case "external":
      case "collection":
        return item(row.key, "All " + row.name, "library");
      case "missing":
        return item(row.key, "Unavailable", "warning");
      case "setup":
        return (
          <button className="bare" onClick={xml}>
            <SourceMark name="xml" />
            <span>Rekordbox…</span>
          </button>
        );
      case "hidden":
        return item("hidden", "Hidden", "hide");
      case "local":
        return item("local", "My tracks", "song");
      case "folder":
        return folderRow(row);
    }
  }
  return (
    <div ref={view.body}>
      <div ref={view.header} hidden={!!query}>
        {item("all", "All tracks", "library")}
        {item("recommended", "Recommended", "smartSnap")}
        {(favorites.size > 0 || source === "favorites") &&
          item("favorites", "Favorites", "star")}
        {(mixes.some(isFavorite) || source === "mixes") &&
          item("mixes", "Favorite mixes", "star")}
        {tree.keepInVault && tree.choosing && (
          <button
            type="button"
            className="bare"
            data-id="cloud-playlists"
            data-hint="Cloud playlists, shared playlists and groups"
            onClick={() => openCloudPlaylists()}
          >
            <Icon name="playlist" />
            <span>Cloud playlists</span>
          </button>
        )}
        {tree.keepInVault &&
          item(
            "vault",
            "Vault",
            "cloud",
            "Browse your Selecta Vault and sync tracks or playlists",
          )}
        {lib.demos.length > 0 && (
          <div className="practiceRow">
            {item("demo", "Demo crate", "waves")}
            {controls}
          </div>
        )}
      </div>
      {query && !view.total && (
        <div className="sourceNoMatch">
          <Empty small icon="search" name="No matches" />
        </div>
      )}
      <div
        className="sourcesWindow"
        style={{
          height: view.total * view.row,
          minHeight: `calc(${view.least}px - var(--clear))`,
        }}
      >
        {view.entries.map((row) => (
          <div
            key={row.key}
            className={
              "sourceItem" +
              (row.kind === "section" ? " sourceHead" : "") +
              (query && row.key === view.marked ? " marked" : "")
            }
            style={{
              height: view.row,
              marginTop: row === view.first ? view.skipped : 0,
              paddingLeft: Math.min(6, row.depth) * 8,
            }}
          >
            {render(row)}
          </div>
        ))}
      </div>
    </div>
  );
}
