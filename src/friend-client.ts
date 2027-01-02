import { creditOf, withCredit } from "./display-credits";
import {
  useCallback,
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
  loadFailed,
  missingHistory,
  playerArgs,
  stillOffered,
  missingTracks,
  type AccessChange,
  type Answers,
  type Borrowed,
  type Found,
  type Friends,
  type FriendClient,
  type FriendTrack,
  type Friend,
} from "./friend-vault";
import { checkSharing, nothingTold, type Told } from "./friend-check";
import { sameLists, songLayout } from "./library-catalog";
import { localStorage } from "./window-storage";
import type { Shelf } from "./vault-work";
import type { HistoryCredit } from "./session-loads";

type Session = {
  client: FriendClient;
  edit: boolean;
  read?: () => Promise<Shelf>;
  pending?: Promise<void>;
  told: Told;
  answers: Answers;
};
type AccessState = {
  session?: Session;
  value?: Friends;
  paused?: boolean;
  problem?: string;
  shelf?: number;
  /** Counts the answers, also equal ones. */
  looked?: number;
};
const listeners = new Set<() => void>();
let state: AccessState = {};
let serial = 0;
export const friendVault = () => state;
export const useFriendVault = () =>
  useSyncExternalStore(subscribe, friendVault);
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
  clearTimeout(retry);
  change(
    client
      ? {
          session: {
            client,
            edit,
            read,
            answers: new Map(),
            told: nothingTold(),
          },
        }
      : {},
  );
  if (client) void refreshFriends();
}
export function updateFriendShelf() {
  if (state.session?.read && state.value?.enabled)
    change({ ...state, shelf: (state.shelf ?? 0) + 1 });
}
export function pauseFriends(paused: boolean) {
  if (!state.session || !!state.paused === paused) return;
  change({ ...state, paused });
}
// The service rechecks access at every step. So a failed request leaves the
// last known answer in place and is made again soon.
let retry: number | undefined;
function retrySoon() {
  clearTimeout(retry);
  retry = window.setTimeout(() => void refreshFriends(), 20_000);
}
const sharersKey = "selecta:friend-vault:sharers";
function rememberSharers({ friends }: Friends) {
  try {
    if (friends.some((f) => f.incoming !== "off"))
      localStorage.setItem(sharersKey, "1");
    else localStorage.removeItem(sharersKey);
  } catch {
    // Only the reason on a row after an offline start depends on it.
  }
}
function hadSharers() {
  try {
    return !!localStorage.getItem(sharersKey);
  } catch {
    return false;
  }
}
function heard(value: Friends) {
  rememberSharers(value);
  const looked = (state.looked ?? 0) + 1;
  // An equal answer must not make the desk draw its library again.
  const same = JSON.stringify(value) === JSON.stringify(state.value);
  change({
    ...state,
    value: same ? state.value : value,
    problem: undefined,
    looked,
  });
}
/** The regular report of the app brings this state along. */
let reported = 0;
export function vaultReported(member: string, value: Friends) {
  if (state.session?.client.member !== member) return;
  serial++;
  reported = Date.now();
  heard(value);
}
export async function refreshFriends() {
  const token = ++serial;
  const { session } = state;
  if (!session) return;
  clearTimeout(retry);
  try {
    const value = await session.client.request<Friends>("state", {
      notice: true,
    });
    if (token === serial) heard(value);
  } catch (e) {
    if (token !== serial) return;
    change({ ...state, problem: String(e) });
    retrySoon();
  }
}
export async function changeAccess(edit: AccessChange) {
  const { session, value } = state;
  if (!session?.edit || !value)
    throw Error("Sign in to Selecta to share your Vault.");
  try {
    const next = await session.client.request<Friends>("set", {
      expectedRevision: value.revision,
      notice: true,
      change: edit,
    });
    if (session !== state.session) return;
    serial++;
    change({ ...state, value: next, problem: undefined });
  } catch (error) {
    await refreshFriends();
    throw error;
  }
}
/** One switch: every track in this Vault for every friend, also later ones.
 * Private tracks stay out. A friend with a choice of their own keeps it until
 * the switch goes off, which ends all access. */
export const sharesVault = (value?: Friends) => !!value && value.all !== "off";
export const shareVault = (on: boolean) =>
  changeAccess(on ? { all: "browse" } : { stop: true });
// Everything the desk opens from a folder it also opens from a friend.
const desktopPlayer = {
  formats: (
    "wav wave flac mp3 mp2 mp1 mpa aif aiff aifc m4a m4b aac alac " +
    "caf ogg oga opus mka mkv webm mp4"
  ).split(" "),
  maxBytes: 4 * 1024 ** 3,
};
export function desktopFriends(member: string): FriendClient {
  return {
    member,
    player: desktopPlayer,
    room: (op, args) =>
      send("selecta", { op: "friend_room_" + op, member, args }),
    request: (op, args) =>
      send("selecta", { op: "friend_vault_" + op, member, args }),
    play: (side, args, { title, artist }) =>
      send("selecta", {
        op: "friend_vault_play",
        member,
        side,
        args,
        title,
        artist,
      }),
    discard: (id) => {
      void send("selecta", { op: "friend_vault_discard", id }).catch(() => {});
    },
  };
}

async function tell(
  session: Session,
  access: Friends,
  lib: Library,
  signal: AbortSignal,
) {
  if (!session.read) return;
  try {
    const proofKey = "selecta:friend-vault:check";
    let proof: string | undefined;
    try {
      proof = localStorage.getItem(proofKey) ?? undefined;
    } catch {
      // Without it everything is said again.
    }
    await checkSharing({
      client: session.client,
      access,
      lib,
      read: session.read,
      signal,
      paused: !!state.paused,
      told: session.told,
      proof,
      remember(proof) {
        try {
          localStorage.setItem(proofKey, proof);
        } catch {
          // The same.
        }
      },
    });
  } catch {
    if (signal.aborted) return;
    // Sharing was changed elsewhere, or nobody answered.
    retrySoon();
    window.setTimeout(() => {
      if (state.session === session)
        change({ ...state, shelf: (state.shelf ?? 0) + 1 });
    }, 25_000);
  }
}

// One check at a time. A lock made during one is sent by the next.
async function queueCheck(
  session: Session,
  access: Friends,
  lib: Library,
  signal: AbortSignal,
) {
  if (session.pending) await session.pending;
  if (signal.aborted || state.session !== session || state.value !== access)
    return;
  session.pending = tell(session, access, lib, signal);
  await session.pending;
  session.pending = undefined;
}

const assigned = new WeakMap<Borrowed, Session>();
type Matches = Omit<Found, "again"> & { session: Session };
export function useFriendLibrary(lib: Library, live: boolean) {
  const session = useSyncExternalStore(subscribe, () => state.session);
  const value = useSyncExternalStore(subscribe, () => state.value);
  const paused = useSyncExternalStore(subscribe, () => state.paused);
  const shelf = useSyncExternalStore(subscribe, () => state.shelf);
  // An equal answer starts no check, but this computer still has to look.
  const hour = useSyncExternalStore(subscribe, () =>
    Math.floor(Date.now() / 3600_000),
  );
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
    if (!session) return;
    const look = () => {
      if (!document.hidden) void refreshFriends();
    };
    const timer = window.setInterval(() => {
      if (Date.now() - reported > 150_000) look();
    }, 60_000);
    window.addEventListener("online", look);
    document.addEventListener("visibilitychange", look);
    return () => {
      clearInterval(timer);
      window.removeEventListener("online", look);
      document.removeEventListener("visibilitychange", look);
    };
  }, [session]);
  useEffect(() => {
    if (!session || !value || !session.read) return;
    const stop = new AbortController();
    const timer = window.setTimeout(
      () => void queueCheck(session, value, latest.current, stop.signal),
      session.told.files.size ? 75 : 500,
    );
    return () => {
      stop.abort();
      clearTimeout(timer);
    };
  }, [session, value, layout, paused, shelf, hour]);
  const getMissing = useMemo(
    () => () => missingTracks({ ...latest.current, catalog: layout.catalog }),
    [layout],
  );
  const offers = useOffers(live, getMissing);
  return useMemo(() => {
    if (!offers) return lib;
    return { ...lib, songs: lib.songs.map(offers) };
  }, [lib, offers]);
}

type Rows = { items: Map<string, Song>; tracks: Song[] };
export function useHistoryOffers(view: Rows | undefined) {
  const getMissing = useMemo(
    () => (view ? () => missingHistory(view.tracks) : undefined),
    [view],
  );
  const offers = useOffers(true, getMissing);
  return useMemo(() => {
    if (!offers || !view) return view;
    const tracks = view.tracks.map(offers);
    return { tracks, items: new Map(tracks.map((t) => [t.id, t])) };
  }, [view, offers]);
}

function useOffers(
  live: boolean,
  getMissing: (() => ReturnType<typeof missingTracks>) | undefined,
) {
  const session = useSyncExternalStore(subscribe, () => state.session);
  const value = useSyncExternalStore(subscribe, () => state.value);
  const offline = useSyncExternalStore(
    subscribe,
    () => !state.value && !!state.problem,
  );
  const looked = useSyncExternalStore(subscribe, () => state.looked);
  const [found, setFound] = useState<Matches>();
  const remember = useCallback(
    (next?: Matches) =>
      setFound((old) => (old && next && sameMatches(old, next) ? old : next)),
    [],
  );
  useEffect(() => {
    if (!session || !live || !getMissing) return;
    if (!value) {
      if (!offline || !hadSharers()) return;
      const why = "Couldn’t check friends’ Vaults";
      const problems = new Map([...getMissing().keys()].map((id) => [id, why]));
      remember({ session, rows: new Map(), problems });
      return;
    }
    if (!value.friends.some((p) => p.incoming !== "off")) {
      remember(undefined);
      return;
    }
    const stop = new AbortController();
    const timer = window.setTimeout(() => {
      findFriendCopies(
        session.client,
        value,
        getMissing(),
        stop.signal,
        session.answers,
      ).then(
        ({ rows, problems, again }) => {
          if (stop.signal.aborted) return;
          for (const offer of rows.values()) assigned.set(offer, session);
          remember({ session, rows, problems });
          if (again) retrySoon();
        },
        () => {
          // Only a newer look ends this one early.
        },
      );
    }, 350);
    return () => {
      clearTimeout(timer);
      stop.abort();
    };
  }, [session, value, offline, getMissing, live, looked, remember]);
  return useMemo(() => {
    if (!session || !live || found?.session !== session) return;
    const people = new Set(
      value?.friends.filter((f) => f.incoming !== "off").map((f) => f.memberId),
    );
    // A newer library keeps the last answers until its own arrive.
    return (row: Song) => withOffer(row, found, people);
  }, [session, value, found, live]);
}

function sameMatches(a: Matches, b: Matches) {
  const copies = ({ session, rows, problems }: Matches) => [
    session,
    ...[...rows].flatMap(([id, { target }]) => [id, target.copyId]),
    ...[...problems].flat(),
  ];
  const [before, after] = [copies(a), copies(b)];
  return (
    before.length === after.length && before.every((x, i) => x === after[i])
  );
}

function withOffer(row: Song, found: Matches, people: Set<string>): Song {
  const offer = found.rows.get(row.id);
  const problem = found.problems.get(row.id);
  if (
    (!offer && !problem) ||
    !row.unavailable ||
    row.privateTrack ||
    row.privateList ||
    row.inheritedLock ||
    row.vaultEntry ||
    row.remote
  )
    return row;
  if (offer && people.has(offer.target.ownerId))
    return { ...row, unavailable: undefined, friendPlay: offer };
  return problem ? { ...row, unavailable: problem, friendIssue: true } : row;
}

/** Loading a row that has no copy because of a failure looks for one again. */
export function lookAgain() {
  const { session } = state;
  if (!session) return;
  for (const [key, { problem }] of session.answers)
    if (problem) session.answers.delete(key);
  void refreshFriends();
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
    key: track.key ?? "",
    tagged: !!track.bpm,
    marks: { bpm: track.bpm ?? 120, cue: 0, grid: 0, drop: 0 },
    friendPlay,
  };
}

// The answer can be older than the copy, so a failed one is looked up again.
async function playCopy(
  session: Session,
  side: Side,
  track: Song & { friendPlay: Borrowed },
): Promise<Song> {
  const { target } = track.friendPlay;
  const { client, answers } = session;
  const { reference, ownerId } = target;
  try {
    return await client.play(side, target, track);
  } catch (error) {
    if (!reference) throw error;
    const args = playerArgs(client, state.value?.formats);
    const [copyId] = await client
      .request<(string | null)[]>("match", {
        ownerId,
        references: [reference],
        ...args,
      })
      .catch(() => [null]);
    try {
      // Still offered: whatever failed may have passed.
      if (!copyId) throw error;
      return await client.play(side, { ...target, copyId }, track);
    } catch (last) {
      const friend = state.value?.friends.find((f) => f.memberId === ownerId);
      if (friend) loadFailed(answers, friend, target);
      void refreshFriends();
      throw last;
    }
  }
}

const names = new Map<string, { song: Song; credit: HistoryCredit }>();
export const borrowedSong = (id: string) => names.get(id)?.song;
export const borrowedHistory = (id: string) => names.get(id)?.credit;
export async function playFromFriend(track: Song, side: Side) {
  const { session } = state;
  const { friendPlay } = track;
  if (
    !session ||
    !friendPlay ||
    assigned.get(friendPlay) !== session ||
    !stillOffered(state.value, friendPlay)
  )
    throw Error("Check friend access in your Selecta account.");
  const loaded = await playCopy(session, side, { ...track, friendPlay });
  const discard = () => session.client.discard(loaded.id);
  if (session !== state.session || !stillOffered(state.value, friendPlay)) {
    discard();
    throw Error("Your access to this recording changed.");
  }
  const shown = creditOf(track);
  const song = withCredit(
    { ...loaded, title: track.title, artist: track.artist },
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
  // The desk may ask before it replaces a playing deck.
  window.setTimeout(discard, 600_000);
  return song;
}
