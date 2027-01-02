import { createContext, useEffect, useLayoutEffect, useRef } from "react";
import { send, complain } from "./api";
import { storePage, validStoreId } from "./beatport-listings";
import type { Progress } from "./music";
import {
  syncedPlaylist,
  unreadId,
  type EntryPoint,
  type Shelf,
  type SourceTrack,
} from "./beatport-data";
export * from "./beatport-data";
export const OpenBeatport = createContext<
  ((request?: EntryPoint) => void) | null
>(null);
export const callBP = <T = void>(
  op: string,
  params: Record<string, unknown> = {},
) => send<T>("beatport", { op, ...params });

export function openStore(id: string) {
  if (!validStoreId(id)) return;
  if ("__TAURI_INTERNALS__" in window)
    void callBP("open", { page: "store", track: id }).catch(complain);
  else window.open(storePage(id), "_blank", "noopener,noreferrer");
}
/** Ask for the open playlist first when its tracks were not read yet. */
export function useReadFirst(list: Parameters<typeof unreadId>[0]) {
  const track = unreadId(list);
  useEffect(() => {
    if (track) void callBP("read_first", { track }).catch(() => undefined);
  }, [track]);
}
/** Follow the open playlist when the account's copy replaces Rekordbox's. */
export function useFollowPlaylist(
  key: string | undefined,
  sets: Shelf["sets"] | undefined,
  follow: (key: string) => void,
) {
  const cached = key ? sets?.[key] : undefined;
  const prior = useRef(cached);
  useLayoutEffect(() => {
    if (sets && prior.current && prior.current.key === key && !cached) {
      const replacement = syncedPlaylist(prior.current, sets);
      if (replacement) follow(replacement);
    }
    prior.current = cached;
  }, [cached, key, sets, follow]);
}
export type Account = {
  configured: boolean;
  signed: boolean;
  signing: boolean;
  canRemember: boolean;
  remember: boolean;
  lab: boolean;
  /** Sign-in opens Beatport's page in a window, not the browser. */
  window: boolean;
};
// The background read of the account's playlists.
export type Sync = {
  running: boolean;
  done: number;
  total: number;
  waiting: number | null;
  problems: { name: string; message: string }[];
  skipped: number;
  requests: number;
  stopped: string | null;
  synced: number | null;
};
export type Activity = {
  account: Account;
  sync: Sync;
  scan: Progress | null;
  folder: string;
  purchases?: string | null;
  waiting: string[];
  task: {
    active: boolean;
    checking: boolean;
    /** Downloaded, not in the library yet. */
    unsaved: string[];
    cancelling: boolean;
    bytes: number;
    current: string;
    title: string;
    total: number;
    complete: number;
    skipped: number;
    errors: { id: string; message: string; recording?: SourceTrack }[];
  };
};
export type Quality = "lossless" | "high" | "medium";
export type Batch = {
  kind: "playlist" | "curated" | "release" | "chart";
  id: string;
  name: string;
};
export type RemoteList = {
  id: string;
  name: string;
  count?: number;
  updated?: string;
};
export type Page<T> = { rows: T[]; more: boolean; total?: number };
export type Proposal = {
  ticket: number;
  separate: boolean;
  title: string;
  artist: string;
  duration?: string;
  catalog?: string;
  tag?: string;
  prefix?: string;
  isrc?: string;
  path: string;
  kind?: string;
};
