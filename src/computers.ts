import { useEffect, useMemo, useSyncExternalStore } from "react";
import { idle, onIdleChange } from "./activity";
import { send, type Side, type Song } from "./api";
import type { ElsewhereList } from "./shared-browser";
import {
  computerOrigin,
  computerParts,
  computerSong,
  computerSource,
  withLocal,
  type Listed,
} from "./computer-rows";

export type Computer = {
  id: string;
  name: string;
  online: boolean;
  synced?: number;
  legacyLists?: boolean;
};
export type Offer = {
  code: string;
  seconds: number;
  pairing: {
    state: "waiting" | "asking" | "paired" | "refused" | "expired" | "failed";
    name?: string;
    reason?: string;
  };
};
type Listing = {
  rows: Listed[];
  // Tracks are places in the rows.
  lists: { key: string; title: string; folder: string[]; tracks: number[] }[];
  withheld: number;
  saved: number;
};
type List = Listing & {
  songs: Song[];
  reading: boolean;
  problem?: string;
};
type Progress = {
  waitingTracks?: number;
  waitingRows?: number;
  longLists?: number;
  longListNames?: string[];
};
type State = Progress & {
  computers: Computer[];
  offer?: Offer;
  problem?: string;
  lists: Record<string, List>;
};
let state: State = { computers: [], lists: {} };
const listeners = new Set<() => void>();
const snapshot = () => state;
function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
function publish(patch: Partial<State>) {
  state = { ...state, ...patch };
  listeners.forEach((fn) => fn());
}
export const desktop = () => "__TAURI_INTERNALS__" in window;
export const computersCommand = <T = void>(
  action: string,
  params: Record<string, unknown> = {},
) => send<T>("computers", { action, ...params });

export async function readComputers() {
  try {
    const view = await computersCommand<
      Progress & {
        offer: Offer | null;
      }
    >("view");
    publish({
      offer: view.offer ?? undefined,
      waitingTracks: view.waitingTracks,
      waitingRows: view.waitingRows,
      longLists: view.longLists,
      longListNames: view.longListNames,
      problem: undefined,
    });
  } catch (e) {
    publish({ offer: undefined, problem: String(e) });
  }
}
export const useComputers = () => useSyncExternalStore(subscribe, snapshot);
const deferred = new Set<string>();
let stopWatching: (() => void) | undefined;
/** The linked computers of a snapshot. Read the list of one that came. */
export function seeComputers(computers: Computer[] = []) {
  const before = state.computers;
  if (JSON.stringify(computers) === JSON.stringify(before)) return;
  if (computers.length) stopWatching ??= onIdleChange(attention);
  else {
    stopWatching?.();
    stopWatching = undefined;
    deferred.clear();
  }
  publish({ computers });
  for (const { id, online } of computers) {
    const known = before.find((c) => c.id === id);
    if (!known || (online && !known.online)) {
      if (online && idle()) deferred.add(id);
      else void openList(id);
    }
  }
}
/** Why a row of another computer can't load now. */
export function offline(id: string) {
  const origin = computerOrigin(id);
  const computer =
    origin && state.computers.find((c) => c.id === origin.computer);
  return computer && !computer.online
    ? computer.name + " is offline"
    : undefined;
}

function change(id: string, patch: Partial<List>) {
  const old = state.lists[id] ?? {
    rows: [],
    lists: [],
    songs: [],
    withheld: 0,
    saved: 0,
    reading: false,
  };
  publish({ lists: { ...state.lists, [id]: { ...old, ...patch } } });
}
const listed = (id: string, listing: Listing) => ({
  ...listing,
  songs: listing.rows.map((row) => computerSong(id, row)),
});
let serial = 0;
/** Ask the other computer for its list. The last one stays until it answers. */
export async function refreshList(id: string) {
  if (state.lists[id]?.reading) return;
  change(id, { reading: true, problem: undefined });
  try {
    const listing = await computersCommand<Listing>("browse", {
      id,
      job: "list-" + ++serial,
    });
    change(id, listed(id, listing));
  } catch (e) {
    change(id, { problem: String(e) });
  } finally {
    change(id, { reading: false });
  }
}
async function openList(id: string) {
  try {
    const { list, busy } = await computersCommand<{
      list: Listing | null;
      busy: boolean;
    }>("saved", { id });
    if (list && !state.lists[id]?.saved) change(id, listed(id, list));
    // During a set, only a click on Refresh reads a list again.
    const online = state.computers.find((c) => c.id === id)?.online;
    if (online && (!list || !busy)) await refreshList(id);
  } catch (e) {
    change(id, { problem: String(e) });
  }
}
/** The playlists of every linked computer, each with all its tracks first. */
export function useComputerLists(): ElsewhereList[] {
  const { computers, lists } = useComputers();
  return useMemo(
    () =>
      computers.flatMap(({ id, name, online }) => {
        const from = { owner: computerSource(id), name, offline: !online };
        return [
          { ...from, key: "all", title: "All tracks" },
          ...(lists[id]?.lists ?? []).map(({ key, title, folder }) => ({
            ...from,
            key,
            title,
            folder,
          })),
        ];
      }),
    [computers, lists],
  );
}
/** The tracks of one of its playlists. */
export function computerTracks({ owner, key }: ElsewhereList) {
  const list = state.lists[computerParts(owner)?.computer ?? ""];
  const tracks = list?.lists.find((l) => l.key === key)?.tracks ?? [];
  return tracks.map((n) => list!.songs[n]);
}
const shown = new Map<string, number>();
// Only a visible, attended list needs the two-second check. The desk
// separately watches transfers and hears when the other computer closes.
let telling = false,
  changed = false;
function tellShown() {
  // A slow hide must never arrive after the next wake.
  if (telling) {
    changed = true;
    return;
  }
  telling = true;
  const ids = document.hidden || idle() ? [] : [...shown.keys()];
  void computersCommand("watch", { ids })
    .catch(() => undefined)
    .finally(() => {
      telling = false;
      if (changed) {
        changed = false;
        tellShown();
      }
    });
}
function attention(asleep: boolean) {
  if (shown.size) tellShown();
  if (!asleep) {
    for (const id of deferred)
      if (state.computers.some((c) => c.id === id && c.online))
        void openList(id);
    deferred.clear();
  }
}
function show(id: string, by: 1 | -1) {
  if (!shown.size) document.addEventListener("visibilitychange", tellShown);
  const before = shown.get(id) ?? 0;
  if (before + by) shown.set(id, before + by);
  else shown.delete(id);
  if (!shown.size) document.removeEventListener("visibilitychange", tellShown);
  if (!before !== !(before + by)) tellShown();
}
/** The other computer's library behind a source of the browser. */
export function useComputerSource(
  source: string,
  local: ReadonlyMap<string, Song>,
) {
  const { computers, lists } = useComputers();
  const part = computerParts(source);
  const computer = part && computers.find((c) => c.id === part.computer);
  const id = computer?.id,
    key = part?.key;
  useEffect(() => {
    if (!id) return;
    void openList(id);
    show(id, 1);
    return () => show(id, -1);
  }, [id]);
  const list = id ? lists[id] : undefined;
  const rows = list?.rows,
    songs = list?.songs,
    online = !!computer?.online;
  const all = useMemo(
    () => (rows && songs ? withLocal(rows, songs, local, online) : []),
    [rows, songs, local, online],
  );
  const playlist = key ? list?.lists.find((l) => l.key === key) : undefined;
  const shown = useMemo(() => {
    const tracks = key ? (playlist?.tracks ?? []).map((n) => all[n]) : all;
    return { tracks, items: new Map(tracks.map((t) => [t.id, t])) };
  }, [all, key, playlist]);
  const gone = !!key && !playlist && !!list?.saved;
  return useMemo(
    () => computer && { ...shown, computer, list, gone },
    [shown, computer, list, gone],
  );
}
export type ComputerLibrary = NonNullable<ReturnType<typeof useComputerSource>>;
/** A dragged row, if the list still has it. */
export function computerRow(id: string) {
  const origin = computerOrigin(id);
  return (
    origin && state.lists[origin.computer]?.songs.find((song) => song.id === id)
  );
}

/** Load a track of another computer. The desk keeps or gives up the deck. */
export async function computerLoad(
  song: Song,
  params: {
    side: Side;
    before: number;
    emptyOnly?: boolean;
    smart?: boolean;
    replace?: boolean;
    offMasterOnly?: boolean;
    muteOnLoad?: boolean;
    soloFader?: boolean;
    allowRoom?: string;
    showTitle?: boolean;
  },
) {
  const origin = computerOrigin(song.id);
  if (!origin) return null;
  const { computer, key } = origin;
  const id = await send<string | null>("pick_computer", {
    ...params,
    id: computer,
    key,
  });
  const list = state.lists[computer];
  if (id && list)
    change(computer, {
      rows: list.rows.map((row) => (row.key === key ? { ...row, id } : row)),
    });
  return id;
}
