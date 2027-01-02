// What a friend shares, as rows of the normal library. Read page by page when
// a pane opens it, and again only after their tracks changed.
import { useEffect, useMemo, useSyncExternalStore } from "react";
import type { Song } from "./api";
import { friendVault, offeredTrack, useFriendVault } from "./friend-client";
import {
  playerArgs,
  type Friend,
  type FriendClient,
  type FriendPage,
  type FriendTrack,
} from "./friend-vault";

const prefix = "friend:";
export const friendSource = (memberId: string) => prefix + memberId;
export const isFriendSource = (source: string) => source.startsWith(prefix);
/** The friends with something to browse, in the order of their names. */
export const libraries = (friends: readonly Friend[] = []) =>
  friends.filter((f) => f.incoming === "browse" && !!f.tracks);

type Shelf = {
  client: FriendClient;
  changed?: number;
  tracks: FriendTrack[];
  reading: boolean;
  problem?: string;
};
let shelves: ReadonlyMap<string, Shelf> = new Map();
const listeners = new Set<() => void>();
function put(id: string, shelf: Shelf) {
  shelves = new Map(shelves).set(id, shelf);
  for (const fn of listeners) fn();
}
const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => void listeners.delete(fn);
};

async function read(client: FriendClient, friend: Friend, formats?: string[]) {
  const { memberId, changed } = friend;
  const known = shelves.get(memberId);
  const same = known?.client === client;
  if (same && (known.reading || (known.changed === changed && !known.problem)))
    return;
  // A list that is read again stays until the new one is complete.
  const before = same ? known.tracks : [];
  put(memberId, { client, changed, tracks: before, reading: true });
  const tracks: FriendTrack[] = [];
  let problem: string | undefined;
  try {
    let cursor: string | null = null;
    do {
      const page: FriendPage = await client.request<FriendPage>("list", {
        ownerId: memberId,
        cursor,
        search: "",
        ...playerArgs(client, formats),
      });
      if (friendVault().session?.client !== client) return;
      tracks.push(...page.tracks);
      cursor = page.cursor;
      if (cursor && tracks.length > before.length)
        put(memberId, { client, changed, tracks: [...tracks], reading: true });
    } while (cursor);
  } catch {
    problem = "Couldn’t read this library";
  }
  put(memberId, {
    client,
    changed,
    tracks: problem ? (tracks.length ? tracks : before) : tracks,
    reading: false,
    problem,
  });
}

export function useFriendSource(source: string) {
  const { session, value } = useFriendVault();
  const id = isFriendSource(source) ? source.slice(prefix.length) : undefined;
  const all = useSyncExternalStore(subscribe, () => shelves);
  const shelf = id === undefined ? undefined : all.get(id);
  const friend = id && libraries(value?.friends).find((f) => f.memberId === id);
  const client = session?.client;
  const formats = value?.formats;
  useEffect(() => {
    if (client && friend) void read(client, friend, formats);
  }, [client, friend, formats]);
  const tracks = shelf?.client === client ? shelf?.tracks : undefined;
  const rows = useMemo(
    () => (friend ? (tracks ?? []).map((t) => offeredTrack(friend, t)) : []),
    [friend, tracks],
  );
  const items = useMemo(
    () => new Map<string, Song>(rows.map((row) => [row.id, row])),
    [rows],
  );
  if (id === undefined) return;
  // Not a friend any more, or nothing shared now.
  if (!friend)
    return {
      tracks: [],
      items: new Map(),
      gone: !session || !!value,
      reading: !value,
    };
  const again = () => client && void read(client, friend, formats);
  return {
    tracks: rows,
    items,
    gone: false,
    reading: !shelf || shelf.reading,
    problem: shelf?.problem,
    again,
  };
}
