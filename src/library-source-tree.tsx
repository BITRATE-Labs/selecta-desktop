import type { ElsewhereList } from "./shared-browser";
import { queueKey } from "./smart-load";
import {
  memo,
  useMemo,
  type Ref,
  useState,
  type DragEvent,
  type ReactNode,
  useContext,
  type KeyboardEvent,
} from "react";
import { send, complain, type Library } from "./api";
import { browserMusic } from "./browser-music";
import { OpenBeatport } from "./beatport";
import { openCloudPlaylists, useVaultPicker } from "./selecta-account";
import type { Point } from "./crate";
import { acceptPlaylistCopy, holds, newPlaylist } from "./track-drag";
import type { PlaylistGroup } from "./library-notes";
import type { Folder } from "./folder-tree";
import { useSources, type Folds, type WalkSources } from "./source-window";
import { SourceRow, stepKeys } from "./source-row";
import type { Source } from "./source-sections";
import { rowSource, selectedEpoch } from "./rekordbox";
import type { Playlist } from "./music";
import { Icon } from "./icons";
import { stagePlaylist, type PlaylistReview } from "./explorer";
import { PlaylistExport } from "./playlist-export";
import { PlaylistImport, PlaylistSource } from "./playlist-import";
import type { EditList } from "./library-menus";
import { moveTo, SourceRows } from "./library-source-rows";
import type { PlaylistLocks } from "./playlist-locks";
import { SourceMenus } from "./library-source-menus";

/** Beside the DJ's own playlists, where a drop makes a new one. */
const besideOwn = (e: DragEvent) =>
  !e.defaultPrevented &&
  holds(e.dataTransfer) &&
  !(e.target as Element).closest(
    '.sourceItem:not(:has([data-section="you"])),[data-source],[data-pick]:not([data-pick="you"])',
  );
type SourceProps = {
  room: Map<string, ElsewhereList>;
  id: string;
  hidden: boolean;
  byList: Map<string, Playlist>;
  walk: Ref<WalkSources>;
  controls?: ReactNode;
  practice: Playlist[];
  lib: Library;
  folders: Folder[];
  folds: Folds;
  source: string;
  select: (s: string) => void;
  recommendFor: (key: string) => void;
  edit: (job: EditList) => void;
  xml: () => void;
};

function useSourceTree(props: SourceProps) {
  const { lib, practice, source, folders, walk, room, folds, id, byList } =
    props;
  const [review, showReview] = useState<PlaylistReview | "source" | null>(null);
  const [allAt, setAllAt] = useState<Point>();
  const [exportList, setExportList] = useState<Playlist>();
  const [unlock, setUnlock] = useState<PlaylistLocks>();
  const [menu, menuAt] = useState<{ list: Playlist; at: Point }>();
  const [groupMenu, groupAt] = useState<{ group: PlaylistGroup; at: Point }>();
  const [far, farAt] = useState<{ crate: ElsewhereList; at: Point }>();
  const openBeatport = useContext(OpenBeatport);
  const keepInVault = useVaultPicker();
  // Null until used. The field may show without it.
  const [find, searchLists] = useState<string | null>(null);
  const view = useSources(
    lib,
    practice,
    source,
    folders,
    walk,
    find ?? "",
    searchLists,
    room,
    folds,
  );
  const pane = Number(id.replace("sources-", ""));
  const [more, showMore] = useState<{ at: Point; sources: Source[] }>();
  const [addAt, showAdd] = useState<Point>();
  const query = find?.trim();
  const marked = id + "-marked";
  // One source needs no row.
  const choosing = view.sources.length > 1;
  // The field stays while there are enough lists to need it, or in use.
  const showSearch = view.many || find !== null;
  const personal = lib.catalog?.playlists ?? [];
  const groups = lib.catalog?.folders ?? [];
  const groupKeys = useMemo(
    () => new Set(lib.catalog?.folders?.map((g) => g.key)),
    [lib.catalog?.folders],
  );
  // Deleted folders can still be named by a playlist received from a peer.
  const groupOf = (list: Playlist) =>
    list.group && groupKeys.has(list.group) ? list.group : "";
  const names = useMemo(() => {
    const out = new Map<string, Playlist[]>();
    for (const list of lib.catalog?.playlists ?? []) {
      if (list.key === queueKey) continue;
      const name = list.name.toLowerCase();
      const named = out.get(name);
      if (named) named.push(list);
      else out.set(name, [list]);
    }
    return out;
  }, [lib.catalog?.playlists]);
  const sameName = (list: Playlist) => names.get(list.name.toLowerCase()) ?? [];
  async function reorderPlaylist(
    key: string,
    target: Playlist,
    after: boolean,
  ) {
    const list = byList.get(key);
    if (!list || key === target.key) return;
    if (groupOf(list) !== groupOf(target)) await moveTo(key, groupOf(target));
    await send("playlist", {
      action: "reorder",
      key,
      anchor: target.key,
      after,
    });
  }

  return {
    ...props,
    review,
    showReview,
    allAt,
    setAllAt,
    exportList,
    setExportList,
    unlock,
    setUnlock,
    menu,
    menuAt,
    groupMenu,
    groupAt,
    far,
    farAt,
    openBeatport,
    keepInVault,
    find,
    searchLists,
    view,
    pane,
    more,
    showMore,
    addAt,
    showAdd,
    query,
    marked,
    choosing,
    showSearch,
    personal,
    groups,
    groupOf,
    sameName,
    reorderPlaylist,
  };
}
export type SourceTreeModel = ReturnType<typeof useSourceTree>;

const below = (el: HTMLElement): Point => {
  const { left, bottom } = el.getBoundingClientRect();
  return { x: left, y: bottom + 2 };
};

function searchKeys(e: KeyboardEvent<HTMLInputElement>, tree: SourceTreeModel) {
  if (e.nativeEvent.isComposing) return;
  const { choosing, find, view, searchLists } = tree;
  if (choosing && !find) stepKeys(e, view.stepSource);
  // Nothing typed here may reach the decks. Without text, Escape
  // leaves the field like any other.
  if (e.key === "Escape") {
    if (find) e.stopPropagation();
    if (find !== null) searchLists(null);
  } else navigateMatches(e, tree);
}

function navigateMatches(
  e: KeyboardEvent<HTMLInputElement>,
  { query, view, select }: SourceTreeModel,
) {
  if (!["ArrowDown", "ArrowUp", "Enter"].includes(e.key)) return;
  e.preventDefault();
  e.stopPropagation();
  if (!query) return;
  if (e.key === "Enter") {
    if (view.marked && !e.repeat) select(view.marked);
  } else view.mark(e.key === "ArrowDown" ? 1 : -1);
}

function playlistSearch(tree: SourceTreeModel, addButton: ReactNode) {
  const { find, id, query, view, marked, searchLists, choosing } = tree;
  return (
    <div className="listSearch">
      <Icon name="search" size={12} />
      <input
        autoFocus={find !== null}
        role="searchbox"
        data-id={id.replace("sources", "list-search")}
        aria-label="Search playlists"
        aria-controls={id}
        aria-activedescendant={query && view.marked ? marked : undefined}
        aria-keyshortcuts="ArrowUp ArrowDown ArrowLeft ArrowRight Enter Escape"
        placeholder="Search playlists"
        autoComplete="off"
        spellCheck={false}
        value={find ?? ""}
        onChange={(e) => searchLists(e.target.value)}
        onKeyDown={(e) => searchKeys(e, tree)}
      />
      {find && (
        <button
          className="bare"
          aria-label="Clear playlist search"
          onClick={() => searchLists(null)}
        >
          <Icon name="close" size={12} />
        </button>
      )}
      {/* The typed name needs the room more. */}
      {choosing && !find && addButton}
      <span className="sr" role="status">
        {query &&
          view.hits.toLocaleString() +
            (view.hits === 1 ? " playlist" : " playlists")}
      </span>
    </div>
  );
}

function listEdge({ view, id }: SourceTreeModel, end = false) {
  if (view.edges === "short") return null;
  const position = end ? "bottom" : "top";
  const label = "Scroll to " + position + " of playlists";
  const button = (
    <button
      type="button"
      aria-label={label}
      aria-controls={id}
      disabled={view.edges === (end ? "end" : "start")}
      data-id={id + "-" + position}
      className={"sourceEdge " + position}
      data-hint={label}
      onClick={() => view.jumpTo(end)}
    >
      <Icon name="toTop" size={14} />
    </button>
  );
  return end ? <div className="sourceFoot">{button}</div> : button;
}

function sourceBar(tree: SourceTreeModel, newFolder: ReactNode) {
  const {
    id,
    searchLists,
    edit,
    showAdd,
    showSearch,
    showReview,
    choosing,
    pane,
    view,
    showMore,
  } = tree;
  const searchButton = (
    <button
      className="bare"
      data-id={id.replace("sources", "show-list-search")}
      aria-label="Search playlists"
      data-hint="Search playlists"
      onClick={() => searchLists("")}
    >
      <Icon name="search" size={13} />
    </button>
  );
  const newButton = (
    <button
      className="bare"
      data-id="new-list"
      aria-label="Create playlist"
      data-hint="Create playlist"
      onClick={() => edit({ action: "create" })}
    >
      <Icon name="plus" size={14} />
    </button>
  );
  // In the row, import and create share one button to leave room.
  const addButton = browserMusic.selectaFiles ? (
    newButton
  ) : (
    <button
      className="bare"
      data-id="add-list"
      aria-label="Add playlist"
      aria-haspopup="dialog"
      data-hint="Add playlist"
      onClick={(e) => showAdd(below(e.currentTarget))}
    >
      <Icon name="plus" size={14} />
    </button>
  );
  const heading = (
    <div className="listHeading">
      <span>Playlists</span>
      {tree.keepInVault && (
        <button
          type="button"
          className="bare"
          aria-label="Cloud playlists"
          data-hint="Cloud playlists"
          data-id="cloud-playlists"
          onClick={() => openCloudPlaylists()}
        >
          <Icon name="cloud" size={14} />
        </button>
      )}
      {!browserMusic.selectaFiles && (
        <button
          className="bare importLists"
          aria-label="Import playlist"
          data-hint="Import playlist"
          onClick={() => showReview("source")}
        >
          <Icon name="update" size={14} />
        </button>
      )}
      {!showSearch && searchButton}
      {newFolder}
      {newButton}
    </div>
  );

  return (
    <div className="sourceBar" ref={view.bar}>
      {choosing ? (
        <div className="sourceLine">
          <SourceRow
            pane={pane}
            sources={view.sources}
            chosen={view.current}
            choose={view.chooseSource}
            step={view.stepSource}
            more={(el, sources) => showMore({ at: below(el), sources })}
          />
          {!showSearch && (
            <span className="sourceTools">
              {searchButton}
              {addButton}
            </span>
          )}
        </div>
      ) : (
        heading
      )}
      {showSearch && playlistSearch(tree, addButton)}
      {listEdge(tree)}
    </div>
  );
}

function playlistDialogs({
  exportList,
  setExportList,
  edit,
  lib,
  review,
  showReview,
  searchLists,
  select,
}: SourceTreeModel) {
  return (
    <>
      {exportList && (
        <PlaylistExport
          list={exportList}
          copy={
            exportList.originIds && exportList.ids.some((id) => rowSource(id))
              ? () => {
                  setExportList(undefined);
                  edit({
                    action: "duplicate",
                    list: exportList,
                    epoch: selectedEpoch(lib, exportList.key),
                  });
                }
              : undefined
          }
          close={() => setExportList(undefined)}
        />
      )}
      {review === "source" ? (
        <PlaylistSource close={() => showReview(null)} preview={showReview} />
      ) : (
        review && (
          <PlaylistImport
            review={review}
            close={() => showReview(null)}
            imported={(key) => {
              searchLists(null);
              select(key);
            }}
          />
        )
      )}
    </>
  );
}

export const SourceTree = memo(function SourceTree(props: SourceProps) {
  const tree = useSourceTree(props);
  const { id, hidden, view, showReview, personal, showAdd, edit, choosing } =
    tree;
  const newFolder = !browserMusic.selectaFiles && (
    <button
      type="button"
      className="bare"
      data-id="new-folder"
      aria-label="New folder"
      data-hint="New folder"
      onClick={() => {
        showAdd(undefined);
        view.chooseSource("you");
        edit({ action: "folder_new" });
      }}
    >
      <Icon name="folder" size={14} />
      {choosing && "New folder…"}
    </button>
  );
  return (
    <nav
      ref={view.viewport}
      onScroll={view.onScroll}
      id={id}
      data-point={hidden ? undefined : id}
      inert={hidden}
      onDragOverCapture={(e) => {
        if (
          !browserMusic.selectaFiles &&
          e.dataTransfer.types.includes("Files")
        ) {
          e.preventDefault();
          e.dataTransfer.dropEffect = "copy";
        }
      }}
      onDropCapture={(e) => {
        if (browserMusic.selectaFiles) return;
        const files = Array.from(e.dataTransfer.files);
        if (!files.some((f) => /\.(selecta|xml|m3u8?)$/i.test(f.name))) return;
        e.preventDefault();
        e.stopPropagation();
        delete document.body.dataset.dropFiles;
        void stagePlaylist(files).then(showReview).catch(complain);
      }}
      onDragOver={(e) => {
        if (!besideOwn(e)) return;
        acceptPlaylistCopy(e);
      }}
      onDragLeave={(e) => e.currentTarget.classList.remove("dropping")}
      onDrop={(e) => {
        e.currentTarget.classList.remove("dropping");
        if (!besideOwn(e)) return;
        e.preventDefault();
        void newPlaylist(personal).catch(complain);
      }}
      onPointerDown={view.letGo}
      className="sourceList"
      data-ends={view.edges !== "short" || undefined}
      aria-label="Playlists and folders"
    >
      {sourceBar(tree, newFolder)}
      {playlistDialogs(tree)}
      <SourceRows tree={tree} />
      {listEdge(tree, true)}
      <SourceMenus tree={tree} newFolder={newFolder} />
    </nav>
  );
});
