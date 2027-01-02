import { Empty, Failed } from "./empty";
import { PaneDestination } from "./track-placement";
import { PlaylistMatch } from "./playlist-target";
import { AbsentTracks } from "./track-visibility";
import {
  memo,
  useLayoutEffect,
  useState,
  type ReactNode,
  type CSSProperties,
} from "react";
import { defaultFields } from "./layout";
import { Icon } from "./icons";
import { fromList } from "./library-notes";
import { on } from "./flags";
import { CrateRows } from "./crate";
import { Columns, ListEdit, SourceTree, TrackOptions } from "./library-parts";
import { DiscoveryBar } from "./discovery-bar";
import { requiresDeck } from "./discovery";
import { computerParts } from "./computer-rows";
import { VaultBar, VaultEmpty } from "./vault-browser";
import { ComputerBar } from "./my-computers";
import { browserMusic } from "./browser-music";
import { usePane, type PaneView, type PanelProps } from "./library-pane-model";
import { usePaneFilters } from "./library-filters";
import { shown } from "./library-state";

function syncPlaylists({
  source: { playlist, source, openBeatport },
}: PaneView) {
  return playlist?.warning &&
    source.startsWith("bp-rekordbox-") &&
    openBeatport &&
    on("beatport_signin") ? (
    <button
      className="bare"
      data-id="sync-beatport-playlists"
      onClick={() => openBeatport({ syncPlaylists: true })}
    >
      <Icon name="reset" size={14} /> Sync from Beatport
    </button>
  ) : null;
}

function useTreeWidth({
  props: { locked },
  tree,
  settings: { update },
}: PaneView) {
  const [treePixels, setTreePixels] = useState(145);
  useLayoutEffect(() => {
    const left = tree.current?.querySelector(".sourceGrip");
    if (!left || !tree.current) return;
    const body = tree.current;
    const measure = () =>
      setTreePixels(
        Math.round(
          left.getBoundingClientRect().left - body.getBoundingClientRect().left,
        ),
      );
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(body);
    if (left.previousElementSibling)
      observer.observe(left.previousElementSibling);
    return () => observer.disconnect();
  }, [locked, tree]);
  const width = (w: number) =>
    update({ sideWidth: Math.min(350, Math.max(85, Math.round(w))) });

  return { treePixels, width };
}

function discoveryBar(view: PaneView) {
  const { update } = view.settings;
  const { source, machine } = view.source;
  const { showModes, pinned, pin, discover, scopes, scopeKey, reasons, rows } =
    view.tracks;
  const current = rows[view.index];
  const reset = {
    sort: { by: "order" as const, desc: false },
    selected: "",
    occurrence: undefined,
  };
  return (
    <>
      {source === "recommended" && (
        <DiscoveryBar
          showModes={showModes}
          reason={current && reasons?.get(current.id)}
          pinned={pinned}
          choose={(value) => {
            pin(value);
            update(reset);
          }}
          playlist={{
            lib: view.props.lib,
            lists: view.props.catalog.byList,
            selection: view.tracks.playlistKey,
            choose: view.tracks.recommendFor,
          }}
          discover={discover}
          scopes={scopes}
          scopeKey={scopeKey}
          change={(discover, recommendationScope) =>
            update({
              discover,
              recommendationScope,
              ...reset,
            })
          }
        />
      )}
      {view.source.vault && <VaultBar source={view.source.vault} />}
      {view.tracks.suggestions && <PlaylistMatch view={view} />}
      <AbsentTracks keys={view.source.recovery?.absent} />
      {machine && <ComputerBar library={machine} />}
    </>
  );
}

function sharedStatus({
  source: { remote, machine },
  settings: { pick },
}: PaneView) {
  const gone = machine ? machine.gone : !remote;
  if (gone)
    return (
      <Empty icon="stopSharing" name="No longer shared">
        <button onClick={() => pick("all")}>All tracks</button>
      </Empty>
    );
  const problem = machine?.list?.problem;
  if (problem)
    return <Empty state="failed" name={problem.replace(/^Error: /, "")} />;
  if (machine ? !machine.list || machine.list.reading : remote?.loading)
    return <Empty state="busy" name="Loading tracks…" />;
  return (machine ?? remote)?.tracks.length ? <NoMatches /> : undefined;
}

const NoMatches = () => <Empty icon="search" name="No matches" />;

function playlistStatus(
  {
    source: { playlist, source },
    props: { lib, music, xml, libraries },
  }: PaneView,
  syncButton: ReactNode,
) {
  if (playlist?.unread) return <Empty icon="playlist" name="Not read yet" />;
  if (playlist?.warning && !playlist.ids.length)
    return (
      <Empty
        icon="playlist"
        name={playlist.warning}
        note={
          !syncButton &&
          source.startsWith("bp-rekordbox-") &&
          "Open it in Rekordbox to fill the cache."
        }
      >
        {syncButton}
      </Empty>
    );
  if (lib.songs.length !== 0) return undefined;
  if (browserMusic.selectaFiles)
    return (
      <Empty icon="song" name="No music yet">
        {browserMusic.selectaService && browserMusic.selectaVaultAvailable && (
          <button
            data-id="library-cloud"
            onClick={() => browserMusic.selectaService?.("selecta")}
          >
            <Icon name="cloud" /> Selecta Cloud
          </button>
        )}
        <button className="primary" onClick={browserMusic.selectaFiles}>
          <Icon name="folder" /> Add music files
        </button>
        {browserMusic.selectaService && (
          <button
            data-id="library-beatport"
            onClick={() => browserMusic.selectaService?.("beatport")}
          >
            <Icon name="disc" /> Beatport
          </button>
        )}
        {browserMusic.selectaComputer && (
          <button onClick={browserMusic.selectaComputer}>
            <Icon name="computer" /> My computer
          </button>
        )}
      </Empty>
    );
  if (lib.discovery?.personal)
    return (
      <Empty icon="song" name="No music yet">
        <button className="primary" onClick={music}>
          <Icon name="folder" /> Add music folder
        </button>
        <button onClick={xml}>
          <Icon name="linkedList" /> Rekordbox…
        </button>
        <button onClick={libraries}>
          <Icon name="library" /> Other libraries…
        </button>
      </Empty>
    );
}

function friendStatus({ source: { friend } }: PaneView) {
  if (friend?.problem)
    return <Failed problem={friend.problem} retry={() => friend.again?.()} />;
  if (friend?.reading) return <Empty state="busy" name="Loading tracks…" />;
  return friend?.tracks.length ? <NoMatches /> : undefined;
}

function emptyHidden(view: PaneView) {
  return (
    <Empty
      icon="hide"
      name={
        view.source.recovery?.absent.length
          ? "Hidden tracks are offline"
          : "No hidden tracks"
      }
    >
      <button onClick={() => view.settings.pick("all")}>All tracks</button>
    </Empty>
  );
}

function emptyRecommendations({
  tracks: { seed, suggestions, sourceRows, setFilter },
}: PaneView) {
  if (!seed) return <Empty icon="smartSnap" name="No playlist chosen" />;
  if (suggestions?.pending)
    return <Empty state="busy" name="Finding tracks…" />;
  if (!suggestions?.seedCount)
    return <Empty icon="playlist" name="No visible tracks in this playlist" />;
  if (sourceRows.length || setFilter !== "all") return <NoMatches />;
  return <Empty icon="smartSnap" name="No other tracks match this playlist" />;
}

function emptyHistory({
  missingScope,
  setFilter,
  target,
  sourceRows,
}: PaneView["tracks"]) {
  if (missingScope) return <Empty state="failed" name="Source unavailable" />;
  if (requiresDeck(setFilter) && !target.anchors.length)
    return <Empty icon="disc" name="No track loaded" />;
  if (setFilter !== "all" && !sourceRows.length) return <NoMatches />;
}

function emptyMessage(view: PaneView, syncButton: ReactNode) {
  const { checking } = view.props;
  const { source, remote, machine } = view.source;
  const { sorting, sourceRows } = view.tracks;
  if (checking || sorting)
    return (
      <Empty
        state="busy"
        name={checking ? "Loading tracks…" : "Sorting tracks…"}
      />
    );
  if (view.source.vault) return <VaultEmpty />;
  if (view.source.friend) return friendStatus(view);
  if (source === "hidden" && !sourceRows.length) return emptyHidden(view);
  if (source === "favorites" && !sourceRows.length)
    return (
      <Empty
        icon="star"
        name={
          view.source.favorites.size
            ? "No favorites available"
            : "No favorites yet"
        }
      />
    );
  if (source === "mixes" && !sourceRows.length)
    return <div className="emptyLibrary">No favorite mixes yet</div>;
  if (view.tracks.suggestions) return emptyRecommendations(view);
  const history = emptyHistory(view.tracks);
  if (history) return history;
  if (remote || machine || source.startsWith("room:"))
    return sharedStatus(view);
  return playlistStatus(view, syncButton);
}

function trackRows(view: PaneView, syncButton: ReactNode, reset: ReactNode) {
  const { number, locked, put, loaded, dense, camelot } = view.props;
  const { p, update, select, sort, pickColumns, reveal } = view.settings;
  const { source, playlist } = view.source;
  const {
    showModes,
    reasons,
    badges,
    dropMatches,
    sorting,
    rows,
    all,
    missing,
  } = view.tracks;
  const { index } = view;
  return (
    <CrateRows
      favorites={view.source.favorites}
      pane={number}
      reasons={showModes ? undefined : reasons}
      badges={badges}
      dropMatches={dropMatches}
      source={source}
      sizes={p.sizes}
      resize={locked ? undefined : (sizes) => update({ sizes })}
      numbers={shown(p).numbers}
      playlist={playlist}
      remote={view.source.remote}
      sorting={sorting}
      emptyMessage={
        emptyMessage(view, syncButton) ??
        (view.tracks.sourceRows.length ? <NoMatches /> : undefined)
      }
      afterRows={reset}
      rows={rows}
      all={all}
      missing={missing.length}
      index={index}
      select={select}
      open={(song, shift) => put(undefined, song, shift ? "shift" : "double")}
      loaded={loaded}
      dense={dense}
      sort={p.sort}
      setSort={sort}
      options={pickColumns}
      show={view.columns.visible}
      camelot={camelot}
      actions={reveal}
    />
  );
}

function paneBody(
  view: PaneView,
  treePixels: number,
  width: (w: number) => void,
  syncButton: ReactNode,
  reset: ReactNode,
) {
  const {
    focus,
    number,
    catalog,
    elsewhere,
    lib,
    practiceControls,
    xml,
    locked,
  } = view.props;
  const { p, update, folds, pick, edit } = view.settings;
  const { source } = view.source;
  const { tree, walk } = view;
  return (
    <div
      className={
        "paneBody" +
        (p.sideHidden ? " sideHidden" : "") +
        (focus === "sources" ? " controllerSources" : "") +
        (focus === "playlists"
          ? " controllerTree"
          : focus === "tracks"
            ? " controllerTracks"
            : "")
      }
      ref={tree}
      style={
        {
          "--side":
            p.sideWidth === 0
              ? "clamp(10.5rem, max(min(21cqw, 14.5rem), 13cqw), 27rem)"
              : p.sideWidth + "px",
        } as CSSProperties
      }
    >
      <SourceTree
        id={"sources-" + number}
        hidden={p.sideHidden}
        room={elsewhere}
        byList={catalog.byList}
        walk={walk}
        lib={lib}
        controls={practiceControls}
        practice={catalog.practice}
        folders={catalog.tree.folders}
        folds={folds}
        source={source}
        select={pick}
        recommendFor={view.tracks.recommendFor}
        edit={edit}
        xml={xml}
      />
      {locked ? (
        <div className="fixedSource" aria-hidden />
      ) : (
        <div
          inert={p.sideHidden}
          className="sourceGrip"
          role="separator"
          aria-label="Playlist width"
          aria-orientation="vertical"
          aria-valuenow={treePixels}
          aria-valuemin={85}
          aria-valuemax={350}
          tabIndex={0}
          onPointerDown={(e) => {
            if (e.button === 0) e.currentTarget.setPointerCapture(e.pointerId);
          }}
          onPointerMove={(e) => {
            if (e.currentTarget.hasPointerCapture(e.pointerId) && tree.current)
              width(e.clientX - tree.current.getBoundingClientRect().left);
          }}
          onDoubleClick={() => update({ sideWidth: 0 })}
          onKeyDown={(e) => {
            if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
              e.stopPropagation();
              e.preventDefault();
              width(treePixels + (e.key === "ArrowLeft" ? -10 : 10));
            }
          }}
        />
      )}
      {trackRows(view, syncButton, reset)}
    </div>
  );
}

function paneMenus(view: PaneView) {
  const { catalog, room, lib, can, put } = view.props;
  const {
    p,
    columnsAt,
    update,
    sort,
    pickColumns,
    actions,
    more,
    edit,
    job,
    closeJob,
  } = view.settings;
  const { playlistNotes, source, remote, playlist } = view.source;
  const { track, actionRow } = view.menu;
  return (
    <>
      {columnsAt && (
        <Columns
          at={columnsAt}
          playlistNotes={playlistNotes}
          fields={view.columns.fields}
          automatic={view.columns.automatic}
          numbers={shown(p).numbers}
          choose={(fields = defaultFields, numbers = true) =>
            update({
              columns:
                fields === defaultFields && numbers
                  ? undefined
                  : { fields, numbers },
              ...(p.sort.by !== "order" &&
              p.sort.by !== "title" &&
              !fields.includes(p.sort.by)
                ? { sort: { by: "title", desc: false } }
                : {}),
            })
          }
          ordered={
            !!remote ||
            !!computerParts(source)?.key ||
            catalog.byList.has(source)
          }
          resetSort={() => sort({ by: "order", desc: false })}
          close={() => pickColumns(undefined)}
        />
      )}
      {track && actions && (
        <TrackOptions
          room={room.sources}
          playlist={catalog.byList.get(source)}
          at={actions.at}
          occurrence={actionRow}
          bulk={actions.bulk}
          song={
            playlist && actionRow != null
              ? fromList(track, playlist, actionRow)
              : track
          }
          close={() => more(undefined)}
          lib={lib}
          source={source}
          can={can}
          put={put}
          rename={(id) => {
            more(undefined);
            edit({ action: "create", id });
          }}
        />
      )}
      {job && (
        <ListEdit
          job={job}
          lists={lib.catalog?.playlists}
          close={closeJob}
          created={(source) =>
            update({
              source,
              selected: "",
              occurrence: undefined,
              sort: { by: "order", desc: false },
            })
          }
        />
      )}
    </>
  );
}

export const WindowPane = memo(function WindowPane(props: PanelProps) {
  const view = usePane(props);
  const syncButton = syncPlaylists(view);
  const filters = usePaneFilters(view, syncButton);
  const { treePixels, width } = useTreeWidth(view);
  const { active, focus, activate, number, wide } = props;
  const { sorting } = view.tracks;
  const { remote } = view.source;
  return (
    <article
      className={
        "shelf " +
        (active ? "current" : "") +
        (wide ? " wide" : "") +
        (focus === "panes" ? " controllerPane" : "")
      }
      aria-busy={sorting}
      data-pane={number}
      data-point={"library-" + number}
      data-room-source={remote?.source}
      aria-label={"Library pane " + (number + 1)}
      onPointerDownCapture={() => activate(number)}
      onFocusCapture={() => activate(number)}
      onClickCapture={() => activate(number)}
      onKeyDownCapture={() => activate(number)}
      onChangeCapture={() => activate(number)}
    >
      {filters.bar}
      {discoveryBar(view)}
      {paneBody(view, treePixels, width, syncButton, filters.reset)}
      {paneMenus(view)}
      <PaneDestination view={view} />
    </article>
  );
});
