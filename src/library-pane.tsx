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
  const { p, update } = view.settings;
  const { source, machine } = view.source;
  const { showModes, setFilter, mix, discover, scopes, scopeKey } = view.tracks;
  return (
    <>
      {source === "recommended" && (
        <DiscoveryBar
          showModes={showModes}
          mode={p.rankingMode ?? "normal"}
          setMode={(value) =>
            update({
              rankingMode: value,
              sort: { by: "order", desc: false },
              selected: "",
              occurrence: undefined,
            })
          }
          filter={setFilter}
          hasDeck={mix.ids.length > 0}
          setFilter={(value) =>
            update({
              setFilter: value,
              sort: { by: "order", desc: false },
              selected: "",
              occurrence: undefined,
            })
          }
          discover={discover}
          scopes={scopes}
          scopeKey={scopeKey}
          change={(discover, recommendationScope) =>
            update({
              discover,
              recommendationScope,
              sort: { by: "order", desc: false },
              selected: "",
              occurrence: undefined,
            })
          }
        />
      )}
      {view.source.vault && <VaultBar source={view.source.vault} />}
      {machine && <ComputerBar library={machine} />}
    </>
  );
}

function computerStatus(machine: NonNullable<PaneView["source"]["machine"]>) {
  if (machine.list?.problem)
    return machine.list.problem.replace(/^Error: /, "");
  if (!machine.list || machine.list.reading) return "Reading the list…";
  return machine.tracks.length ? "No matches" : "Empty";
}

function sharedStatus({
  source: { remote, machine },
  settings: { pick },
}: PaneView) {
  if (remote)
    return (
      <div className="emptyLibrary" role="status">
        {remote.loading
          ? "Loading…"
          : remote.tracks.length
            ? "No matches"
            : "Empty"}
      </div>
    );
  if (machine && !machine.gone)
    return (
      <div className="emptyLibrary" role="status">
        {computerStatus(machine)}
      </div>
    );
  return (
    <div className="emptyLibrary" role="status">
      No longer shared{" "}
      <button className="bare" onClick={() => pick("all")}>
        Show all tracks
      </button>
    </div>
  );
}

function playlistStatus(
  { source: { playlist, source }, props: { lib, music, xml } }: PaneView,
  syncButton: ReactNode,
) {
  if (playlist?.unread)
    return (
      <div className="emptyLibrary" role="status">
        Not read yet
      </div>
    );
  if (playlist?.warning && !playlist.ids.length)
    return (
      <div className="emptyLibrary" role="status">
        {playlist.warning}
        {syncButton}
        {!syncButton &&
          source.startsWith("bp-rekordbox-") &&
          " Open it in Rekordbox to fill the cache."}
      </div>
    );
  if (lib.songs.length !== 0) return undefined;
  if (browserMusic.selectaFiles)
    return (
      <div className="emptyLibrary">
        <button onClick={browserMusic.selectaFiles}>Add music files</button>
        {browserMusic.selectaComputer && (
          <button onClick={browserMusic.selectaComputer}>My computer</button>
        )}
        {browserMusic.selectaVault && (
          <button onClick={browserMusic.selectaVault}>Open Vault</button>
        )}
      </div>
    );
  if (lib.discovery?.personal)
    return (
      <div className="emptyLibrary" role="status">
        <button className="bare" onClick={music}>
          <Icon name="folder" /> Add music folder
        </button>
        <button className="bare" onClick={xml}>
          Rekordbox…
        </button>
      </div>
    );
}

function emptyMessage(view: PaneView, syncButton: ReactNode) {
  const { checking } = view.props;
  const { source, remote, machine } = view.source;
  const { sorting, missingScope, setFilter, mix, sourceRows } = view.tracks;
  if (checking || sorting)
    return (
      <div className="emptyLibrary" role="status">
        <span className="libraryBusy" aria-hidden="true" />
        {checking ? "Loading tracks…" : "Sorting tracks…"}
      </div>
    );
  if (view.source.vault) return <VaultEmpty />;
  if (missingScope) return <p>Source unavailable</p>;
  if (requiresDeck(setFilter) && !mix.ids.length)
    return <p>Load a track or clear Set history</p>;
  if (setFilter !== "all" && !sourceRows.length) return <p>No matches</p>;
  if (remote || machine || source.startsWith("room:"))
    return sharedStatus(view);
  return playlistStatus(view, syncButton);
}

function trackRows(view: PaneView, syncButton: ReactNode) {
  const { number, locked, put, loaded, dense, camelot } = view.props;
  const { p, update, select, sort, pickColumns, reveal } = view.settings;
  const { source, playlist, visibleFields } = view.source;
  const {
    showModes,
    reasons,
    badges,
    dropMatches,
    sorting,
    rows,
    matching,
    missing,
  } = view.tracks;
  const { index } = view;
  return (
    <CrateRows
      pane={number}
      reasons={showModes ? undefined : reasons}
      badges={badges}
      dropMatches={dropMatches}
      source={source}
      sizes={p.sizes}
      resize={locked ? undefined : (sizes) => update({ sizes })}
      numbers={shown(p).numbers}
      playlist={playlist}
      sorting={sorting}
      emptyMessage={emptyMessage(view, syncButton)}
      rows={rows}
      all={matching}
      missing={missing.length}
      index={index}
      select={select}
      open={(song, shift) => put(undefined, song, shift ? "shift" : "double")}
      loaded={loaded}
      dense={dense}
      sort={p.sort}
      setSort={sort}
      options={pickColumns}
      show={visibleFields}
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
              ? "clamp(10.5rem,21cqw,14.5rem)"
              : p.sideWidth + "px",
        } as CSSProperties
      }
    >
      <SourceTree
        id={"sources-" + number}
        hidden={p.sideHidden}
        hasCopies={catalog.hasCopies}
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
      {trackRows(view, syncButton)}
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
          {...shown(p)}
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
  const { active, focus, activate, number } = props;
  const { sorting } = view.tracks;
  const { remote } = view.source;
  return (
    <article
      className={
        "shelf " +
        (active ? "current" : "") +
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
      {filters}
      {discoveryBar(view)}
      {paneBody(view, treePixels, width, syncButton)}
      {paneMenus(view)}
    </article>
  );
});
