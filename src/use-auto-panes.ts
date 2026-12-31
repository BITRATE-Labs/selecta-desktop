import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  type Dispatch,
  type RefObject,
  type SetStateAction,
} from "react";
import type { Snapshot, Song } from "./api";
import {
  autoPanes,
  leastPane,
  placePanes,
  rankPanes,
  type PaneUse,
} from "./auto-panes";
import { useTextScale } from "./display";
import {
  paneCount,
  paneIndices,
  type PaneLayout,
  type Shelf,
  type State,
} from "./library-state";

// By identity. Closing the library does not make its panes unused.
const used = paneIndices.map(() => 0);
export const touchPane = (pane?: Shelf) => {
  if (pane) used[pane.identity] = performance.now();
};
const busy = 5000;

const paneAt = (node: Element | null | undefined) => {
  const n = node?.closest<HTMLElement>("[data-pane]")?.dataset.pane;
  return n === undefined ? undefined : Number(n);
};
const space = (grid: HTMLElement | null) => ({
  width: grid?.clientWidth ?? 0,
  height: grid?.clientHeight ?? 0,
});

export function useAutoPanes({
  layout,
  dense,
  state,
  set,
  grid,
  latest,
  tracksIn,
}: {
  layout: PaneLayout;
  dense: boolean;
  state: State;
  set: Dispatch<SetStateAction<State>>;
  grid: RefObject<HTMLDivElement | null>;
  latest: RefObject<Snapshot | undefined>;
  /** Undefined for the whole library, which says nothing about a pane. */
  tracksIn: (source: string) => Song[] | undefined;
}) {
  const auto = layout === "fit";
  const mode = auto ? (state.fit?.mode ?? state.mode) : layout;
  const shown = useMemo(
    () => (auto && state.fit?.shown) || paneIndices.slice(0, paneCount[mode]),
    [auto, state.fit, mode],
  );
  const scale = useTextScale();
  const least = useMemo(() => leastPane(scale, dense), [scale, dense]);
  const uses = (panes: Shelf[], active: number): PaneUse[] => {
    const decks =
      latest.current?.view.board.decks.filter((d) => d.length) ?? [];
    const focus = paneAt(grid.current?.querySelector(":focus-visible"));
    return panes.map((p, n) => {
      const ids = new Set(
        decks.length ? tracksIn(p.source)?.map((t) => t.id) : [],
      );
      const here = decks.filter((d) => ids.has(d.id));
      const at = used[p.identity];
      return {
        using: focus === n || (at > 0 && performance.now() - at < busy),
        playing: here.some((d) => d.playing),
        loaded: here.length > 0,
        used: at || Number(n === active),
      };
    });
  };
  // Read when the space changes, never followed.
  const facts = useRef(uses);
  useLayoutEffect(() => {
    facts.current = uses;
  });

  const undecided = !state.fit;
  useLayoutEffect(() => {
    const el = grid.current;
    if (!auto || !el) {
      set((old) => (old.fit ? { ...old, fit: undefined } : old));
      return;
    }
    // Nothing moves under a pressed button or a dragged track.
    let held = false,
      dragging = false;
    const decide = () => {
      const size = space(el);
      if (held || !size.width || !size.height) return;
      set((old) => {
        const panes = facts.current(old.panes, old.active);
        const fit = autoPanes(size, least, panes, old.fit, old.hand);
        if (fit === old.fit) return old;
        const active = fit.shown.includes(old.active)
          ? old.active
          : rankPanes(panes).find((n) => fit.shown.includes(n))!;
        return { ...old, fit, active };
      });
    };
    const press = (e: Event) => {
      held = true;
      dragging = e.type === "dragstart";
    };
    const release = (e: Event) => {
      // A drag takes the pointer over.
      if (e.type === "pointercancel" && dragging) return;
      held = dragging = false;
      decide();
    };
    decide();
    const observer = new ResizeObserver(decide);
    observer.observe(el);
    const starts = ["pointerdown", "dragstart"],
      ends = ["pointerup", "pointercancel", "dragend"];
    for (const name of starts) el.addEventListener(name, press);
    for (const name of ends) window.addEventListener(name, release);
    return () => {
      observer.disconnect();
      for (const name of starts) el.removeEventListener(name, press);
      for (const name of ends) window.removeEventListener(name, release);
    };
  }, [auto, undecided, least, grid, set]);
  useLayoutEffect(() => {
    set((old) => {
      const active = shown.includes(old.active)
        ? old.active
        : shown[shown.length - 1];
      return old.mode === mode && old.active === active
        ? old
        : { ...old, mode, active };
    });
  }, [mode, shown, set]);

  const toggle = useCallback(
    (n: number) =>
      set((old) => {
        if (!old.fit) return old;
        const panes = old.fit.shown.includes(n)
          ? old.fit.shown.filter((i) => i !== n)
          : [...old.fit.shown, n];
        if (!panes.length) return old;
        const fit = placePanes(
          old.fit.space,
          panes,
          space(grid.current),
          least,
        );
        return { ...old, fit, hand: { ...old.hand, [fit.space]: fit.shown } };
      }),
    [set, grid, least],
  );
  const reset = useCallback(
    () =>
      set((old) =>
        old.fit
          ? {
              ...old,
              fit: undefined,
              hand: { ...old.hand, [old.fit.space]: undefined },
            }
          : old,
      ),
    [set],
  );
  return { auto, mode, shown, toggle, reset };
}
