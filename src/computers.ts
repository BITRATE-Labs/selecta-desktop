import { useEffect, useMemo, useSyncExternalStore } from "react";
import { complain, send, type Side, type Song } from "./api";
import {
  computerOrigin,
  computerSong,
  computerSource,
  isComputer,
  withLocal,
  type Listed,
} from "./computer-rows";

export type Computer = { id: string; name: string; serves: boolean };
export type Offer = {
  code: string;
  seconds: number;
  pairing: {
    state: "waiting" | "asking" | "paired" | "refused" | "expired" | "failed";
    name?: string;
    reason?: string;
  };
};
type Listing = { rows: Listed[]; withheld: number; saved: number };
type List = Listing & {
  songs: Song[];
  reading: boolean;
  // It answered since Selecta opened.
  connected: boolean;
  problem?: string;
};
export type Copy = { job: string; title: string; done: number; total: number };
type State = {
  computers: Computer[];
  offer?: Offer;
  problem?: string;
  lists: Record<string, List>;
  copies: Copy[];
};
let state: State = { computers: [], lists: {}, copies: [] };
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
    const view = await computersCommand<{
      computers: Computer[];
      offer: Offer | null;
      jobs: Record<string, { done: number; total: number }>;
    }>("view");
    publish({
      computers: view.computers,
      offer: view.offer ?? undefined,
      problem: undefined,
      copies: state.copies.map((c) => ({ ...c, ...view.jobs[c.job] })),
    });
  } catch (e) {
    publish({ computers: [], offer: undefined, problem: String(e) });
  }
}
let started = false;
export function useComputers() {
  const current = useSyncExternalStore(subscribe, snapshot);
  useEffect(() => {
    if (started || !desktop()) return;
    started = true;
    void readComputers();
  }, []);
  return current;
}

function change(id: string, patch: Partial<List>) {
  const old = state.lists[id] ?? {
    rows: [],
    songs: [],
    withheld: 0,
    saved: 0,
    reading: false,
    connected: false,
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
    change(id, { ...listed(id, listing), connected: true });
  } catch (e) {
    change(id, { problem: String(e), connected: false });
  } finally {
    change(id, { reading: false });
  }
}
const opened = new Set<string>();
async function openList(id: string) {
  if (opened.has(id)) return;
  opened.add(id);
  try {
    const { list, busy } = await computersCommand<{
      list: Listing | null;
      busy: boolean;
    }>("saved", { id });
    if (list) change(id, listed(id, list));
    // During a set, only a click on Refresh reads a list again.
    if (!list || !busy) await refreshList(id);
  } catch (e) {
    opened.delete(id);
    change(id, { problem: String(e) });
  }
}
/** The other computer's library behind a source of the browser. */
export function useComputerSource(
  source: string,
  local: ReadonlyMap<string, Song>,
) {
  const { computers, lists } = useComputers();
  const computer = isComputer(source)
    ? computers.find((c) => !c.serves && computerSource(c.id) === source)
    : undefined;
  const id = computer?.id;
  useEffect(() => {
    if (id) void openList(id);
  }, [id]);
  const list = id ? lists[id] : undefined;
  const rows = list?.rows,
    songs = list?.songs,
    connected = !!list?.connected;
  const shown = useMemo(() => {
    const tracks =
      rows && songs ? withLocal(rows, songs, local, connected) : [];
    return { tracks, items: new Map(tracks.map((t) => [t.id, t])) };
  }, [rows, songs, local, connected]);
  return useMemo(
    () => computer && { ...shown, computer, list },
    [shown, computer, list],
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

let watching = false;
/** Follow progress only while something runs that this window started. */
async function watch() {
  if (watching) return;
  watching = true;
  while (state.copies.length) {
    await readComputers();
    await new Promise((done) => setTimeout(done, 400));
  }
  watching = false;
}
const stopped = new Set<string>();
export function stopCopy(job: string) {
  stopped.add(job);
  void computersCommand("stop", { job }).catch(complain);
}
/** Copy a track here, then load it. The desk keeps or gives up the deck. */
export async function computerLoad(
  song: Song,
  params: {
    side: Side;
    before: number;
    emptyOnly?: boolean;
    smart?: boolean;
    muteOnLoad?: boolean;
    catch?: boolean;
    allowRoom?: string;
  },
) {
  const origin = computerOrigin(song.id);
  if (!origin) return null;
  const { computer, key } = origin;
  const job = "load-" + ++serial;
  publish({
    copies: [...state.copies, { job, title: song.title, done: 0, total: 0 }],
  });
  void watch();
  try {
    const id = await send<string | null>("pick_computer", {
      ...params,
      id: computer,
      key,
      job,
    });
    const list = state.lists[computer];
    if (id && list)
      change(computer, {
        rows: list.rows.map((row) => (row.key === key ? { ...row, id } : row)),
      });
    return id;
  } catch (e) {
    if (stopped.has(job)) return null;
    // It may be gone. Tracks copied earlier now show as this computer's own.
    if (state.lists[computer]) change(computer, { connected: false });
    throw e;
  } finally {
    stopped.delete(job);
    publish({ copies: state.copies.filter((c) => c.job !== job) });
  }
}
