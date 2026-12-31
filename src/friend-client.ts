import { creditOf, withCredit } from "./display-credits";
import {
  useEffect,
  useMemo,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { send, type Library, type Side, type Song } from "./api";
import {
  findFriendCopies,
  missingHistory,
  stillOffered,
  missingTracks,
  type Answers,
  type Borrowed,
  type Friends,
  type FriendClient,
  type FriendTrack,
  type Friend,
} from "./friend-vault";
import { checkSharing } from "./friend-check";
import { sameLists, songLayout } from "./library-catalog";
import { localStorage } from "./window-storage";
import type { Shelf } from "./vault-work";
import type { HistoryCredit } from "./session-loads";

type Session = {
  client: FriendClient;
  edit: boolean;
  read?: () => Promise<Shelf>;
  pending?: Promise<void>;
  stale?: boolean;
  proof?: string;
  answers?: Answers;
};
type AccessState = {
  session?: Session;
  value?: Friends;
  paused?: boolean;
  busy?: string;
  problem?: string;
  shelf?: number;
};
const listeners = new Set<() => void>();
let state: AccessState = {};
let serial = 0;
export const useFriendVault = () =>
  useSyncExternalStore(subscribe, () => state);
function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
function change(next: AccessState) {
  state = next;
  for (const fn of listeners) fn();
}

import { contacts } from "./room-social-session";
export function connectFriends(
  client?: FriendClient,
  edit = false,
  read?: Session["read"],
) {
  serial++;
  names.clear();
  contacts.connect(client?.room, edit);
  change(client ? { session: { client, edit, read } } : {});
  if (client) void refreshFriends();
}
export function updateFriendShelf() {
  if (state.session?.read && state.value?.enabled)
    change({ ...state, shelf: (state.shelf ?? 0) + 1 });
}
export function pauseFriends(paused: boolean) {
  if (!state.session || !!state.paused === paused) return;
  change({ ...state, paused, busy: undefined });
  if (!paused) void refreshFriends();
}
export async function refreshFriends() {
  const token = ++serial;
  const { session } = state;
  if (!session) return;
  try {
    const value = await session.client.request<Friends>("state", {});
    if (token === serial)
      change({ ...state, value, problem: undefined, busy: undefined });
  } catch (e) {
    if (token === serial)
      change({
        ...state,
        value: undefined,
        problem: String(e),
        busy: undefined,
      });
  }
}
export function appliedAccess(client: FriendClient, value: Friends) {
  if (client !== state.session?.client) return;
  serial++;
  change({ ...state, value, busy: undefined, problem: undefined });
}
export function desktopFriends(member: string): FriendClient {
  return {
    room: (op, args) =>
      send("selecta", { op: "friend_room_" + op, member, args }),
    request: (op, args) =>
      send("selecta", { op: "friend_vault_" + op, member, args }),
    play: (side, args) =>
      send("selecta", { op: "friend_vault_play", member, side, args }),
    discard: (id) => {
      void send("selecta", { op: "friend_vault_discard", id }).catch(() => {});
    },
  };
}

async function publish(
  session: Session,
  access: Friends,
  lib: Library,
  signal: AbortSignal,
) {
  if (
    !session.read ||
    !access.enabled ||
    (access.index && !access.index.here) ||
    !lib.catalog
  )
    return;
  const note = (busy?: string, problem?: string) => {
    if (!signal.aborted && state.session === session)
      change({ ...state, busy, problem });
  };
  try {
    const proofKey = "selecta:friend-vault:check";
    try {
      session.proof ??= localStorage.getItem(proofKey) ?? undefined;
    } catch {
      // A locked profile can still use the in-memory proof.
    }
    const updated = await checkSharing({
      client: session.client,
      access,
      lib,
      read: session.read,
      signal,
      paused: !!state.paused,
      prior: session.proof,
      progress: note,
      remember(proof) {
        if (state.session !== session) return;
        session.proof = proof;
        try {
          localStorage.setItem(proofKey, proof);
        } catch {
          // Check again after reopening if local storage is unavailable.
        }
      },
    });
    note();
    if (updated && state.session === session) await refreshFriends();
  } catch (e) {
    if (signal.aborted) session.stale = true;
    else note(undefined, String(e));
  }
}

// Serialize pages and refresh the offset after an interrupted write. A
// response can arrive after a pause or a change of library.
async function queueCheck(
  session: Session,
  access: Friends,
  lib: Library,
  signal: AbortSignal,
) {
  if (session.pending) await session.pending;
  if (signal.aborted || state.session !== session || state.value !== access)
    return;
  if (session.stale) {
    session.stale = false;
    await refreshFriends();
    return;
  }
  session.pending = publish(session, access, lib, signal);
  await session.pending;
  session.pending = undefined;
}

const assigned = new WeakMap<Borrowed, Session>();
type Matches = { session: Session; rows: Map<string, Borrowed> };
export function useFriendLibrary(lib: Library, solo: boolean) {
  const session = useSyncExternalStore(subscribe, () => state.session);
  const value = useSyncExternalStore(subscribe, () => state.value);
  const paused = useSyncExternalStore(subscribe, () => state.paused);
  const shelf = useSyncExternalStore(subscribe, () => state.shelf);
  const latest = useRef(lib);
  useLayoutEffect(() => {
    latest.current = lib;
  }, [lib]);
  // Only plays, cues or notes changed? Reuse the existing matches and ongoing check.
  const songs = songLayout(lib.songs);
  const lists = useRef(lib.catalog);
  const catalog = useMemo(() => {
    const { current } = lists;
    if (!current || !lib.catalog || !sameLists(current, lib.catalog))
      lists.current = lib.catalog;
    return lists.current;
  }, [lib.catalog]);
  const layout = useMemo(() => ({ songs, catalog }), [songs, catalog]);
  useEffect(() => {
    if (!session || (paused && !session.read)) return;
    const timer = window.setInterval(() => {
      if ((!paused && !document.hidden) || state.problem) void refreshFriends();
    }, 180000);
    return () => clearInterval(timer);
  }, [session, paused]);
  useEffect(() => {
    if (!session || !value || !session.read || !value.enabled) return;
    const stop = new AbortController();
    const timer = window.setTimeout(
      () => void queueCheck(session, value, latest.current, stop.signal),
      value.index?.active ? 75 : 500,
    );
    return () => {
      stop.abort();
      clearTimeout(timer);
    };
  }, [session, value, layout, paused, shelf]);
  const getMissing = useMemo(
    () => () => missingTracks({ ...latest.current, catalog: layout.catalog }),
    [layout],
  );
  const offers = useOffers(solo, getMissing);
  return useMemo(() => {
    if (!offers) return lib;
    return { ...lib, songs: lib.songs.map(offers) };
  }, [lib, offers]);
}

type Rows = { items: Map<string, Song>; tracks: Song[] };
export function useHistoryOffers(view: Rows | undefined, solo: boolean) {
  const getMissing = useMemo(
    () => (view ? () => missingHistory(view.tracks) : undefined),
    [view],
  );
  const offers = useOffers(solo, getMissing);
  return useMemo(() => {
    if (!offers || !view) return view;
    const tracks = view.tracks.map(offers);
    return { tracks, items: new Map(tracks.map((t) => [t.id, t])) };
  }, [view, offers]);
}

function useOffers(
  solo: boolean,
  getMissing: (() => ReturnType<typeof missingTracks>) | undefined,
) {
  const session = useSyncExternalStore(subscribe, () => state.session);
  const value = useSyncExternalStore(subscribe, () => state.value);
  const paused = useSyncExternalStore(subscribe, () => state.paused);
  const [found, remember] = useState<Matches>();
  useEffect(() => {
    if (
      !session ||
      !value ||
      !solo ||
      !getMissing ||
      !value.friends.some((p) => p.incoming !== "off")
    ) {
      remember(undefined);
      return;
    }
    if (paused) return;
    const stop = new AbortController();
    const timer = window.setTimeout(() => {
      const missing = getMissing();
      if (!missing.size) {
        remember(undefined);
        return;
      }
      void findFriendCopies(
        session.client,
        value.friends,
        missing,
        stop.signal,
        (session.answers ??= new Map()),
      ).then(
        (next) => {
          if (stop.signal.aborted) return;
          for (const offer of next.values()) assigned.set(offer, session);
          remember(next.size ? { session, rows: next } : undefined);
        },
        () => {
          if (!stop.signal.aborted) remember(undefined);
        },
      );
    }, 350);
    return () => {
      clearTimeout(timer);
      stop.abort();
    };
  }, [session, value, getMissing, solo, paused]);
  return useMemo(() => {
    if (
      !session ||
      !solo ||
      !value ||
      !getMissing ||
      found?.session !== session
    )
      return;
    // An offer names its row. It stays while a changed library is checked.
    const people = new Set(
      value.friends.filter((f) => f.incoming !== "off").map((f) => f.memberId),
    );
    return (row: Song): Song => {
      const offer = found.rows.get(row.id);
      if (
        !offer ||
        !people.has(offer.target.ownerId) ||
        !row.unavailable ||
        row.privateTrack ||
        row.privateList ||
        row.inheritedLock ||
        row.vaultEntry ||
        row.remote
      )
        return row;
      return { ...row, unavailable: undefined, friendPlay: offer };
    };
  }, [session, value, found, getMissing, solo]);
}

export function offeredTrack(friend: Friend, track: FriendTrack): Song {
  const friendPlay = {
    target: { ownerId: friend.memberId, copyId: track.copyId },
    from: friend.displayName,
  };
  if (state.session) assigned.set(friendPlay, state.session);
  return {
    id: "friend:" + track.copyId,
    meta: { TotalTime: String(track.durationMs / 1000) },
    title: track.title,
    artist: track.artist,
    path: "",
    key: "",
    tagged: false,
    marks: { bpm: 120, cue: 0, grid: 0, drop: 0 },
    friendPlay,
  };
}

const names = new Map<string, { song: Song; credit: HistoryCredit }>();
export const borrowedSong = (id: string) => names.get(id)?.song;
export const borrowedHistory = (id: string) => names.get(id)?.credit;
export async function playFromFriend(track: Song, side: Side) {
  const { session } = state;
  if (
    !session ||
    !track.friendPlay ||
    assigned.get(track.friendPlay) !== session ||
    !stillOffered(state.value, track.friendPlay)
  )
    throw Error("Check friend access in your Selecta account.");
  const loaded = await session.client.play(side, track.friendPlay.target);
  const discard = () => session.client.discard(loaded.id);
  if (
    session !== state.session ||
    !stillOffered(state.value, track.friendPlay)
  ) {
    discard();
    throw Error("Your access to this recording changed.");
  }
  const shown = creditOf(track);
  const song = withCredit(
    {
      ...loaded,
      title: track.title,
      artist: track.artist,
      privateTrack: true,
    },
    shown.title,
    shown.artist,
    shown.versionLabel,
  );
  names.set(song.id, {
    song,
    credit: {
      reference: track.id,
      title: track.title,
      artist: track.artist,
      key: track.key,
      frames: Math.round((Number(track.meta?.TotalTime) || 0) * 48000),
      bpm: track.tagged ? track.marks.bpm : undefined,
    },
  });
  if (names.size > 32) names.delete(names.keys().next().value!);
  window.setTimeout(discard, 30000);
  return song;
}
