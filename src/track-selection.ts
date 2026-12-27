import {
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
  type MouseEvent,
} from "react";
import { complain, offerUndo, send, type Song } from "./api";
import { elsewhere } from "./deck-drop";
import type { Playlist } from "./music";
import { addRows } from "./track-drag";
import { restoreRows } from "./library-notes";

let copied: Song[] = [];
export async function addTracks(
  list: Playlist,
  tracks: Song[],
  duplicates: "ask" | "skip" = "ask",
) {
  if (tracks.some((t) => t.unavailable && !elsewhere(t)))
    throw Error("Select tracks available on this computer.");
  await addRows(list, tracks, undefined, duplicates);
}
// The caller names each row by its place in the whole list and its track.
export async function removeRows(list: Playlist, rows: [number, string][]) {
  const { key, name } = list;
  const restore = restoreRows(list, rows);
  await send("playlist", { action: "remove_rows", key, rows, keys: list.rows });
  offerUndo({
    text: `Removed ${rows.length} ${rows.length === 1 ? "track" : "tracks"} from ${name}`,
    undo: () => send("playlist", restore),
  });
}
type Selection = {
  order: string[];
  anchor: number;
  cursor: number;
  items: Set<number>;
};
function canEditPlaylist(e: KeyboardEvent, pane: Element, sorting: boolean) {
  return !(
    // Only a real key press edits playlists, never an agent's.
    !e.isTrusted ||
    e.defaultPrevented ||
    e.repeat ||
    e.altKey ||
    e.shiftKey ||
    e.isComposing ||
    sorting ||
    !pane.classList.contains("current") ||
    !(e.target instanceof HTMLElement) ||
    !pane.contains(e.target) ||
    e.target.closest(
      "input,textarea,select,[contenteditable],dialog,.trackOptions",
    ) ||
    document.querySelector("dialog[open]")
  );
}

function nativePlaylist(list: Playlist | undefined) {
  return list?.key.startsWith("mine-") ? list : undefined;
}

function playlistShortcut(e: KeyboardEvent) {
  const key = e.key.toLowerCase();
  if (!e.ctrlKey && !e.metaKey) return key === "delete" ? "delete" : undefined;
  switch (key) {
    case "a":
      return "all";
    case "v":
      return "paste";
    case "c":
      return "copy";
  }
}

export function useTrackSelection(
  root: RefObject<HTMLDivElement | null>,
  source: string,
  rows: Song[],
  index: number,
  playlist: Playlist | undefined,
  positions: number[] | undefined,
  sorting: boolean,
  select: (id: string, occurrence: number) => void,
) {
  const order = useMemo(
    () => [source, ...rows.map((t) => t.listRow?.row ?? t.id)],
    [source, rows],
  );
  const [state, set] = useState<Selection>();
  // A controller turn or arrow key moves the cursor without a mouse event.
  // Retire the old picks so returning to that row cannot revive a bulk edit.
  if (state && state.cursor !== index) set(undefined);
  const picks = useMemo(
    () =>
      state &&
      state.cursor === index &&
      state.order.length === order.length &&
      state.order.every((id, i) => id === order[i])
        ? state
        : undefined,
    [state, order, index],
  );
  const items = picks?.items;
  // Where the list goes on once the deleted rows have left it.
  const deleted = useRef<{ source: string; length: number; at: number }>(
    undefined,
  );
  useLayoutEffect(() => {
    const after = deleted.current;
    if (after?.length !== rows.length) return;
    deleted.current = undefined;
    const { at } = after;
    const on = document.activeElement;
    if (
      !rows[at] ||
      after.source !== source ||
      (on !== document.body && !root.current?.contains(on))
    )
      return;
    select(rows[at].id, at);
    set({ order, anchor: at, cursor: at, items: new Set([at]) });
    root.current
      ?.querySelector<HTMLElement>(`[aria-posinset="${at + 1}"]`)
      ?.focus({ preventScroll: true });
  }, [root, source, rows, order, select]);
  const choose = (pos: number, e: MouseEvent) => {
    deleted.current = undefined;
    const toggle = e.ctrlKey || e.metaKey;
    const range = e.shiftKey && picks != null;
    const anchor = range ? picks.anchor : pos;
    const next = new Set(toggle ? (items ?? [index]) : []);
    if (range)
      for (let i = Math.min(anchor, pos); i <= Math.max(anchor, pos); i++)
        next.add(i);
    else if (toggle && next.has(pos)) next.delete(pos);
    else next.add(pos);
    set({ order, anchor, cursor: pos, items: next });
    return range || toggle;
  };
  useLayoutEffect(() => {
    const pane = root.current?.closest(".shelf");
    if (!pane) return;
    const key = (e: KeyboardEvent) => {
      if (!canEditPlaylist(e, pane, sorting)) return;
      const action = playlistShortcut(e);
      if (!action) return;
      const native = nativePlaylist(playlist);
      if (action === "all") {
        e.preventDefault();
        set({
          order,
          anchor: index,
          cursor: index,
          items: new Set(rows.keys()),
        });
        return;
      }
      if (
        action === "paste" &&
        copied.length &&
        playlist &&
        (native || playlist.overlay)
      ) {
        e.preventDefault();
        void addTracks(playlist, copied).catch(complain);
        return;
      }
      if (!items?.size) return;
      const selected = Array.from(items).sort((a, b) => a - b);
      if (action === "copy") {
        e.preventDefault();
        copied = selected.map((i) => rows[i]);
        return;
      }
      if (action === "delete" && native) {
        e.preventDefault();
        const left = Array.from(rows.keys()).filter((i) => !items.has(i));
        const at = Math.min(selected[0], left.length - 1);
        const after = { source, length: left.length, at };
        deleted.current = after;
        void removeRows(
          native,
          selected.map((i) => [positions?.[i] ?? i, rows[i].id]),
        )
          .then(() => {
            set((old) => (old === picks ? undefined : old));
            // Chosen before the others go, so the list does not jump.
            if (deleted.current === after && at >= 0)
              select(rows[left[at]].id, left[at]);
          })
          .catch((error) => {
            deleted.current = undefined;
            complain(error);
          });
      }
    };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, [
    root,
    index,
    order,
    items,
    picks,
    rows,
    playlist,
    positions,
    sorting,
    select,
    source,
  ]);
  return { items, choose };
}
