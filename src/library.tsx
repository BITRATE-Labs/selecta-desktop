import { JoinRequests } from "./join-requests";
import { bands } from "./workspace-splits";
import { SideLibrary } from "./library-resize";
import { createPortal } from "react-dom";
import {
  Activity,
  memo,
  useContext,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type Ref,
  type RefObject,
} from "react";
import type { Song, Library, Side, DeckSlots, Snapshot } from "./api";
import type { Layout } from "./layout";
import { usePreloadPaused } from "./preload-work";
import { Icon } from "./icons";
import { Pop } from "./widgets";
import { paneOrder } from "./pane-order";
import { back, fit, press as descend, turn, type Level } from "./browse-focus";
import { libraryIndex } from "./library-parts";
import { roomBrowser, roomSource, type ElsewhereList } from "./shared-browser";
import { computerRow, useComputerLists } from "./computers";
import { useSharedCrates } from "./sharing";
import { controllerLoads } from "./select-next";
import { setSetting, useSetting } from "./settings-store";
import {
  type Split,
  type PaneLayout,
  type Shelf,
  splits,
  splitNames,
  read,
  paneCount,
  paneIndices,
  keysIn,
  useSavePanes,
  describePane,
} from "./library-state";
import { type PaneApi, resolveSource, usePreview } from "./library-pane-model";
import { historyKey } from "./history-library";
import { linkSource, type Provider } from "./library-catalog";
import { WindowPane } from "./library-pane";
import { AutoPanes } from "./pane-picker";
import { touchPane, useAutoPanes } from "./use-auto-panes";

export { splitNames, splits, type PaneLayout } from "./library-state";

const sourceNames = new Map([
  ["recommended", "Recommended"],
  ["favorites", "Favorites"],
  ["mixes", "Favorite mixes"],
  ["hidden", "Hidden"],
  ["all", "All tracks"],
  ["local", "My tracks"],
  ["demo", "Demo crate"],
  ["vault", "Vault"],
  ["beatport", "Beatport"],
]);

/** As the playlist tree calls it. */
function sourceName(source: string, catalog: ReturnType<typeof libraryIndex>) {
  const name = catalog.byList.get(source)?.name ?? sourceNames.get(source);
  if (name) return name;
  if (historyKey(source)) return "History";
  if (source.startsWith("room:")) return "Shared playlist";
  if (catalog.hasSource(source))
    return source.endsWith("missing")
      ? "Unavailable"
      : "All " + linkSource(source as Provider).name;
  return source.split(/[\\/]/).findLast(Boolean) ?? source;
}

export type BrowserApi = Omit<
  PaneApi,
  "encoder" | "expand" | "source" | "hasSources" | "press"
> & {
  encoder: (by: number) => void;
  /** A shared browser knob can enter a pane, source or playlist. Only a
   * deck-specific press has a destination for a track. */
  press: (side?: Side) => Song | undefined;
  folders: () => void;
  roomDrop: (token: string) => Song | undefined;
  observeFocus: (field: Element | null) => void;
  split: (n: PaneLayout) => void;
  searchPane: (n: number) => void;
  stepPane: (step: number) => void;
};
type Props = {
  checking: boolean;
  preview: boolean;
  bridge: Ref<BrowserApi>;
  libraryHost?: Ref<HTMLElement>;
  layoutSlot: HTMLElement | null;
  latest: RefObject<Snapshot | undefined>;
  slide: "enter" | "away" | "";
  lib: Library;
  layout: Layout;
  ids: string;
  allowed: string;
  put: (
    i: Side | undefined,
    t: Song,
    gesture?: "double" | "shift" | "queue",
  ) => void;
  xml: () => void;
  libraries: () => void;
  music: () => void;
  shared: boolean;
  demo: () => void;
};
export const Browser = memo(function Browser({
  libraryHost,
  checking,
  preview,
  bridge,
  layoutSlot,
  latest,
  slide,
  lib,
  layout,
  ids,
  allowed,
  put,
  xml,
  libraries,
  music,
  shared,
  demo,
}: Props) {
  const [state, set] = useState(read);
  const side = useContext(SideLibrary);
  const pref = side ? "browse.sideSplit" : "browse.split";
  const regular = useSetting("browse.split") as PaneLayout;
  const docked = useSetting("browse.sideSplit") as PaneLayout | "auto";
  const choice = !side
    ? regular
    : docked !== "auto"
      ? docked
      : regular === "splitX"
        ? "splitY"
        : regular;
  const [arrange, arrangePanes] = useState<{ to: Split; picks: number[] }>();
  const grid = useRef<HTMLDivElement>(null),
    apis = useRef<(PaneApi | null)[]>([]);
  const active = useRef(state.active);
  // The ref answers a burst of controller input before React commits.
  const [level, showLevel] = useState<Level>();
  const levelRef = useRef<Level>(undefined);
  const sourceBack = useSetting("labs.controllerBack");
  const panes = useRef(state.panes);
  useLayoutEffect(() => {
    panes.current = state.panes;
  }, [state.panes]);
  const canChoose = useCallback(
    () => sourceBack && !!apis.current[active.current]?.hasSources(),
    [sourceBack],
  );
  const go = useCallback((l: Level | undefined) => {
    if (l === "sources" && levelRef.current !== l)
      apis.current[active.current]?.source(0);
    levelRef.current = l;
    showLevel(l);
  }, []);
  const [hover, point] = useState("");
  const preloadPaused = usePreloadPaused();
  const local = !shared && !preloadPaused && "__TAURI_INTERNALS__" in window;
  const [held, hoverLocal] = useState("");
  useEffect(() => {
    if (!local) {
      hoverLocal("");
      return;
    }
    const timer = window.setTimeout(() => hoverLocal(hover), hover ? 250 : 140);
    return () => window.clearTimeout(timer);
  }, [hover, local]);
  useEffect(() => {
    point("");
    hoverLocal("");
  }, [shared]);
  useLayoutEffect(() => {
    active.current = state.active;
  }, [state.active]);
  useLayoutEffect(() => {
    const l = levelRef.current;
    if (l === "sources" || l === "panes") {
      const next = fit(l, shown.length, canChoose());
      if (l !== next) go(next);
    }
  });
  const bind = useCallback((n: number, api: PaneApi | null) => {
    apis.current[n] = api;
  }, []);
  const loaded = useMemo(() => ids.split("|") as DeckSlots<string>, [ids]);
  const can = useMemo(
    () => [...allowed].map((c) => c === "1") as DeckSlots<boolean>,
    [allowed],
  );
  const crates = useSharedCrates();
  const catalog = useMemo(() => libraryIndex(lib), [lib]);
  const room = useMemo(
    () => roomBrowser(crates, catalog.items),
    [crates, catalog],
  );
  const computers = useComputerLists();
  const elsewhere = useMemo(
    () =>
      new Map<string, ElsewhereList>([
        ...room.sources,
        ...computers.map((l) => [roomSource(l), l] as const),
      ]),
    [room, computers],
  );
  const byId = catalog.items;
  const { auto, mode, shown, toggle, reset } = useAutoPanes({
    layout: choice,
    dense: layout.dense,
    state,
    set,
    grid,
    latest,
    tracksIn: (source) =>
      ["all", "local"].includes(source)
        ? undefined
        : (room.sources.get(source)?.tracks ?? catalog.pick(source)),
  });
  // Panes Auto has shown stay mounted, so they come back where they were.
  const kept = useRef(new Set<number>());
  if (!auto) kept.current.clear();
  else for (const n of shown) kept.current.add(n);
  const keys = useMemo(
    () => keysIn(lib.songs, layout.camelot),
    [lib, layout.camelot],
  );

  useSavePanes(state);
  const resize = useCallback(
    (mode: PaneLayout) => {
      setSetting(pref, mode);
      arrangePanes(undefined);
    },
    [pref],
  );
  // The event's pane wins immediately, including keyboard-initiated clicks in a
  // background WebView where focusing a field need not produce focusin.
  const activate = useCallback((i: number) => {
    active.current = i;
    touchPane(panes.current[i]);
    set((old) => (old.active === i ? old : { ...old, active: i }));
  }, []);
  // A background WebView can change its active element without a focusin.
  // Observe the transition from the existing snapshot poll, independently of
  // renders. A memoized browser can be idle for the entire focus interval.
  const lastFocus = useRef<Element | null>(null);
  const leaveField = () => {
    const field = document.activeElement;
    if (field instanceof HTMLElement && field.closest("[data-pane]"))
      field.blur();
  };
  useImperativeHandle(
    bridge,
    () => ({
      roomDrop: (token) => room.drops.get(token) ?? computerRow(token),
      observeFocus: (field) => {
        if (field === lastFocus.current) return;
        lastFocus.current = field;
        const n = field?.closest<HTMLElement>("[data-pane]")?.dataset.pane;
        if (n != null && Number(n) !== active.current) activate(Number(n));
      },
      focus: () => apis.current[active.current]?.focus(),
      move: (v) => apis.current[active.current]?.move(v),
      track: () => apis.current[active.current]?.track(),
      folders: () => {
        const l = levelRef.current ?? "tracks";
        go(back(l, shown.length, canChoose()));
      },
      encoder: (by) => {
        const l = levelRef.current ?? "tracks";
        go(l);
        if (l === "sources") apis.current[active.current]?.source(by);
        else if (l !== "panes")
          apis.current[active.current]?.encoder(by, l === "playlists");
        else {
          leaveField();
          activate(
            shown[turn(shown.indexOf(active.current), by, shown.length)],
          );
        }
      },
      passed: (row) => apis.current[row.pane]?.passed(row),
      press: (side) => {
        const l = levelRef.current ?? "tracks";
        // A source or a folder opens or closes. On a playlist, on to its tracks.
        if (l === "playlists" && apis.current[active.current]?.expand()) return;
        if (l === "sources") apis.current[active.current]?.source(0, true);
        go(descend(l, canChoose()));
        return l === "tracks" && side !== undefined
          ? apis.current[active.current]?.press(side)
          : undefined;
      },
      stepPane: (step) => {
        const size = shown.length;
        leaveField();
        activate(shown[(shown.indexOf(active.current) + size + step) % size]);
      },
      searchPane: (n) => {
        if (!apis.current[n]) return;
        activate(n);
        apis.current[n]?.focus();
      },
      split: (n) => resize(n),
      open: (source) => {
        go(undefined);
        // The arrows and deck keys work on its tracks at once.
        if (document.activeElement instanceof HTMLElement)
          document.activeElement.blur();
        apis.current[active.current]?.open(source);
      },
    }),
    [resize, activate, go, shown, room, canChoose],
  );
  const change = useCallback(
    (i: number, patch: Partial<Shelf>, own = false) => {
      if (
        !own &&
        ["selected", "source", "sort", "search"].some((key) => key in patch)
      )
        controllerLoads.moved(i);
      if (!own) touchPane(panes.current[i]);
      set((old) => ({
        ...old,
        panes: old.panes.map((p, n) => (n === i ? { ...p, ...patch } : p)),
      }));
    },
    [],
  );
  const { col, row } = state;

  usePreview(
    "hover",
    preview,
    byId.get(lib.catalog?.native_ids?.[hover]?.id ?? hover),
    550,
  );

  const count = shown.length;
  const { tall, wide, style, lone } = useGrid(
    mode,
    shown,
    col,
    row,
    // Auto only adds a row where there is room for it.
    !!layoutSlot && !auto,
    grid,
  );
  function chooseSlot(index: number) {
    if (!arrange) return;
    const { to, picks } = arrange;
    if (picks.includes(index)) {
      arrangePanes({ to, picks: picks.filter((n) => n !== index) });
      return;
    }
    const selected = [...picks, index];
    const size = paneCount[to];
    if (selected.length < Math.min(count, size)) {
      arrangePanes({ to, picks: selected });
      return;
    }
    const order = paneOrder(count, size, selected);
    setSetting(pref, to);
    controllerLoads.clear();
    set((old) => {
      const next = order.indexOf(old.active);
      return {
        ...old,
        mode: to,
        active: next < size ? next : 0,
        panes: order.map((i) => old.panes[i]),
        hand: undefined,
      };
    });
    arrangePanes(undefined);
    go(undefined);
  }
  function paneLabel(i: number) {
    const pane = state.panes[i];
    const far = elsewhere.get(pane.source);
    const name =
      (far?.key === "all" ? far.name : far?.title) ??
      sourceName(
        resolveSource({ lib, catalog }, pane, pane.source === "vault"),
        catalog,
      );
    return describePane(pane, name);
  }
  function adjust(i: number, value: number) {
    if (!grid.current) return;
    const min = Math.min(
      0.45,
      Math.max(
        0.2,
        i < 0 ? 99 / grid.current.clientHeight : 320 / grid.current.clientWidth,
      ),
    );
    set((v) => ({
      ...v,
      [i < 0 ? "row" : "col"]: Math.min(1 - min, Math.max(min, value)),
    }));
  }
  const grip = (i: number) => {
    if (layout.locked) return null;
    const horiz = i < 0,
      at = horiz ? row : col;
    return (
      <div
        key={i}
        className={"grip " + (horiz ? "rowGrip" : "columnGrip")}
        style={
          horiz
            ? { top: 100 * at + "%" }
            : {
                left: 100 * at + "%",
                ...(lone !== undefined &&
                  (lone < 2
                    ? { top: 100 * row + "%" }
                    : { bottom: 100 * (1 - row) + "%" })),
              }
        }
        role="separator"
        aria-label={horiz ? "Library row height" : "Pane split " + (i + 1)}
        aria-valuenow={Math.round(100 * at)}
        aria-orientation={horiz ? "horizontal" : "vertical"}
        tabIndex={0}
        onPointerDown={(e) => {
          if (e.button === 0) e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          if (!e.currentTarget.hasPointerCapture(e.pointerId) || !grid.current)
            return;
          const r = grid.current.getBoundingClientRect();
          adjust(
            i,
            horiz
              ? (e.clientY - r.top) / r.height
              : (e.clientX - r.left) / r.width,
          );
        }}
        onKeyDown={(e) => {
          if (e.key.startsWith("Arrow")) {
            e.preventDefault();
            e.stopPropagation();
            adjust(
              i,
              at + (["ArrowUp", "ArrowLeft"].includes(e.key) ? -0.03 : 0.03),
            );
          }
        }}
        onDoubleClick={() => adjust(i, 0.5)}
      />
    );
  };
  function paneSelector() {
    if (!layoutSlot) return null;
    return createPortal(
      <div className="browserTools">
        <div className="paneCounts" role="group" aria-label="Visible panes">
          {splits.map((n) => (
            <button
              key={n}
              data-id={"panes-" + n}
              aria-pressed={!auto && mode === n}
              aria-label={splitNames[n]}
              data-hint={
                splitNames[n] + (auto ? "" : " · Shift-click to arrange panes")
              }
              onClick={(e) => {
                if (e.shiftKey && !auto && (count > 1 || n !== "one"))
                  arrangePanes({ to: n, picks: [] });
                else resize(n);
              }}
            >
              <Icon name={n} size={17} />
            </button>
          ))}
          <AutoPanes
            on={auto}
            shown={shown}
            choose={() => resize("fit")}
            toggle={toggle}
            reset={state.fit && state.hand?.[state.fit.space] && reset}
            label={paneLabel}
          />
        </div>
      </div>,
      layoutSlot,
    );
  }
  function arrangeDialog() {
    if (!arrange) return null;
    const growing = paneCount[arrange.to] > count;
    const gridMode = growing ? arrange.to : mode;

    return (
      <Pop title="Arrange panes" close={() => arrangePanes(undefined)}>
        <div className="arrangePanes">
          <p aria-live="polite">
            {growing
              ? "Place pane " +
                (arrange.picks.length + 1) +
                " · " +
                paneLabel(arrange.picks.length)
              : "Choose pane " +
                (arrange.picks.length + 1) +
                " of " +
                paneCount[arrange.to] +
                " · " +
                splitNames[arrange.to]}
          </p>
          <div className={"paneMap " + gridMode}>
            {paneIndices.slice(0, paneCount[gridMode]).map((i) => {
              const rank = arrange.picks.indexOf(i);
              return (
                <button
                  key={i}
                  data-id={"arrange-" + i}
                  aria-pressed={rank >= 0}
                  onClick={() => chooseSlot(i)}
                >
                  <b>
                    {growing
                      ? rank < 0
                        ? "Place here"
                        : "Pane " + (rank + 1)
                      : "Pane " + (i + 1)}
                  </b>
                  {(!growing || rank >= 0) && (
                    <span>{paneLabel(growing ? rank : i)}</span>
                  )}
                  {!growing && rank >= 0 && <strong>{rank + 1}</strong>}
                </button>
              );
            })}
          </div>
        </div>
      </Pop>
    );
  }
  return (
    <section
      ref={libraryHost}
      className={"crate" + (slide ? " " + slide : "")}
      data-point="library"
      inert={!layout.library}
      aria-label="Library"
    >
      <JoinRequests />
      {paneSelector()}
      <div
        className="paneGrid"
        ref={grid}
        style={style}
        onPointerOver={
          preview || local
            ? (event) =>
                point(
                  (event.target as HTMLElement).closest("[data-room-source]")
                    ? ""
                    : ((event.target as HTMLElement).closest<HTMLElement>(
                        "[data-track]",
                      )?.dataset.track ?? ""),
                )
            : undefined
        }
        onPointerLeave={() => point("")}
        onWheelCapture={(event) => {
          const pane = (event.target as Element).closest<HTMLElement>(
            "[data-pane]",
          );
          if (pane) touchPane(state.panes[Number(pane.dataset.pane)]);
        }}
        onScrollCapture={() => point("")}
        onPointerDownCapture={() => {
          point("");
          go(undefined);
        }}
      >
        {paneIndices
          .filter((n) => shown.includes(n) || kept.current.has(n))
          .map((n) => (
            <Activity
              key={state.panes[n].identity}
              mode={shown.includes(n) ? "visible" : "hidden"}
            >
              <WindowPane
                checking={checking}
                locked={layout.locked}
                practiceControls={
                  !shared ? (
                    <>
                      {lib.demos.length >= 2 && (
                        <button
                          className="bare pairDemo"
                          data-id={n === 0 ? "demo" : undefined}
                          aria-label="Load demo pair"
                          disabled={!can[0] || !can[1]}
                          onClick={demo}
                        >
                          <Icon name="loadPair" size={15} />
                        </button>
                      )}
                    </>
                  ) : null
                }
                preview={preview}
                local={local}
                hovered={
                  local && n === state.active
                    ? byId.get(lib.catalog?.native_ids?.[held]?.id ?? held)
                    : undefined
                }
                lib={lib}
                pane={state.panes[n]}
                number={n}
                wide={lone === n}
                active={n === state.active}
                activate={activate}
                change={change}
                loaded={loaded}
                can={can}
                put={put}
                room={room}
                elsewhere={elsewhere}
                catalog={catalog}
                keys={keys}
                xml={xml}
                libraries={libraries}
                music={music}
                camelot={layout.camelot}
                dense={layout.dense}
                showFilters={layout.filters}
                bind={bind}
                focus={n === state.active ? level : undefined}
              />
            </Activity>
          ))}
        {wide && grip(0)}
        {tall && grip(-1)}
      </div>
      {arrangeDialog()}
    </section>
  );
});

function useGrid(
  mode: Split,
  shown: number[],
  col: number,
  row: number,
  crowded: boolean,
  grid: RefObject<HTMLDivElement | null>,
) {
  const tall = mode === "splitY" || mode === "quad",
    wide = mode === "splitX" || mode === "quad";
  const twoRows = tall && crowded;
  useLayoutEffect(() => {
    const main = grid.current?.closest("main");
    if (!main || !twoRows) return;
    main.dataset.paneRows = "2";
    return () => {
      delete main.dataset.paneRows;
    };
  }, [twoRows, grid]);
  // Three of four: the one without a neighbour has its row to itself.
  const lone =
    mode === "quad"
      ? shown.find((n) => !shown.includes(n % 2 ? n - 1 : n + 1))
      : undefined;
  const style = {
    ...bands("x", wide ? [col, 1 - col] : [1]),
    gridTemplateRows: bands("y", tall ? [row, 1 - row] : [1]).gridTemplateRows,
  };
  return { tall, wide, style, lone };
}
