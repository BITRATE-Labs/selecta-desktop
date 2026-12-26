import {
  useLayoutEffect,
  useMemo,
  useState,
  type RefObject,
  type MouseEvent,
} from "react";
import { complain, send, type Song } from "./api";
import type { Playlist } from "./music";
import { exactId } from "./rekordbox";
import { confirmAdditions } from "./playlist-duplicates";
import { uniqueAdds } from "./library-drop";
import { saveAddition } from "./track-drag";

let copied: Song[] = [];
export async function addTracks(
  list: Playlist,
  tracks: Song[],
  duplicates: "ask" | "skip" = "ask",
) {
  if (tracks.some((t) => t.unavailable || t.remote))
    throw Error("Select tracks available on this computer.");
  const resolved: string[] = [];
  for (const t of tracks) resolved.push(await exactId(t.id));
  const ids =
    duplicates === "skip"
      ? uniqueAdds(list.ids, resolved)
      : await confirmAdditions(list, resolved);
  if (!ids.length) return;
  if (list.overlay) return saveAddition(list, ids);
  await send("playlist", {
    action: "insert",
    key: list.key,
    ids,
    allow_duplicates: uniqueAdds(list.ids, ids).length !== ids.length,
  });
}
type Selection = {
  order: string[];
  anchor: number;
  cursor: number;
  items: Set<number>;
};
export function useTrackSelection(
  root: RefObject<HTMLDivElement | null>,
  source: string,
  rows: Song[],
  index: number,
  playlist: Playlist | undefined,
  positions: number[] | undefined,
  sorting: boolean,
) {
  const order = useMemo(
    () => [source, ...rows.map((t) => t.id)],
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
  const choose = (pos: number, e: MouseEvent) => {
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
      if (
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
      )
        return;
      const ctrl = e.ctrlKey || e.metaKey;
      const k = e.key.toLowerCase();
      const native = playlist?.key.startsWith("mine-");
      if (ctrl && k === "a") {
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
        ctrl &&
        k === "v" &&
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
      if (ctrl && k === "c") {
        e.preventDefault();
        copied = selected.map((i) => rows[i]);
        return;
      }
      if (!ctrl && k === "delete" && native && playlist) {
        e.preventDefault();
        const entries = selected.map((i) => [positions?.[i] ?? i, rows[i].id]);
        void send("playlist", {
          action: "remove_rows",
          key: playlist.key,
          rows: entries,
        })
          .then(() => set((old) => (old === picks ? undefined : old)))
          .catch(complain);
      }
    };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, [root, index, order, items, picks, rows, playlist, positions, sorting]);
  return { items, choose };
}
