import type { Library, Song, Side } from "./api";
import type { Folder, Stored } from "./selecta-data";
import { links, privateTracks } from "./library-catalog.ts";
import {
  fileIdPattern as exact,
  isPlaylistReference,
  recordingOf,
  setApart,
} from "./playlist-recording.ts";
import { artistKeys, titleKey } from "./recording-match.ts";

export type Access = "off" | "matches" | "browse";
export type Friend = {
  memberId: string;
  displayName: string;
  mode: Access;
  override: Access | null;
  incoming: Access;
  /** How many of their tracks this DJ can open. */
  tracks?: number;
  /** When their open tracks last changed. An earlier answer is then asked again. */
  changed?: number;
};
/** What this app can open. */
export type Player = { formats: string[]; maxBytes: number };
export type Friends = {
  all: Access;
  enabled: boolean;
  version: number;
  turn: number;
  revision: number;
  friends: Friend[];
  /** The formats the service can tell apart. An older service doesn't say. */
  formats?: string[];
  /** An older app on another computer shares its own list, and only that. */
  held?: boolean;
  /** This computer has locks there. */
  locks?: boolean;
};
export type AccessChange =
  { all: Access } | { memberId: string; mode: Access | null } | { stop: true };
type Credit = {
  title: string;
  artist: string;
  isrc?: string;
  beatport?: string;
  spotify?: string;
  tidal?: string;
  durationMs?: number;
};
type Tempo = { bpm?: number; key?: string };
export type Shareable = Credit & Tempo & { entryId: string; fileSha: string };
export type Reference = Credit | { fileId: string } | { fileSha: string };
export type Target = { ownerId: string; copyId: string; reference?: Reference };
/** Of the DJ's own row. A room shows these, never the friend's file name. */
export type Names = Pick<Song, "title" | "artist">;
export type Borrowed = { target: Target; from: string };
export function stillOffered(state: Friends | undefined, offer: Borrowed) {
  const permission = state?.friends.find(
    (f) => f.memberId === offer.target.ownerId,
  )?.incoming;
  return (
    permission === "browse" ||
    (permission === "matches" && !!offer.target.reference)
  );
}
export type FriendTrack = {
  title: string;
  artist: string;
  durationMs: number;
  copyId: string;
} & Tempo;
export type FriendPage = { tracks: FriendTrack[]; cursor: string | null };
export type FriendClient = {
  room?: <T>(
    operation: "list" | "update" | "identify" | "request",
    args: object,
  ) => Promise<T>;
  member?: string;
  player: Player;
  request: <T>(
    operation: "list" | "match" | "state" | "set" | "tracks",
    args: object,
  ) => Promise<T>;
  play: (side: Side, target: Target, names: Names) => Promise<Song>;
  discard: (id: string) => void;
};

const readable = (title: string, artist: string) =>
  title.length <= 300 &&
  artist.length <= 300 &&
  !/[\p{Cc}\p{Bidi_Control}]/u.test(title + artist);

function credit(s: Song): Credit | undefined {
  const artist = s.artist.trim(),
    name = s.title.trim(),
    mix = s.meta?.Mix?.trim();
  const title =
    mix && titleKey(name, mix) !== titleKey(name) ? `${name} (${mix})` : name;
  if (!titleKey(title) || !artistKeys(artist).size) return;
  if (!readable(title, artist)) return;
  const { isrc, beatport, spotify, tidal, seconds = 0 } = recordingOf(s);
  const durationMs = Math.round(seconds * 1000);
  return {
    title,
    artist,
    ...(isrc && { isrc }),
    ...(beatport && { beatport }),
    ...(spotify && { spotify }),
    ...(tidal && { tidal }),
    ...(durationMs > 0 && durationMs < 86400000 && { durationMs }),
  };
}

// Native playlist bindings arrive after the first library pass. Check both
// the original row and its exact local file, including rows with two sources.
export function blockedTracks(lib: Library) {
  const { catalog } = lib;
  const { privateMarks, covered, privateFromList } = privateTracks(
    catalog,
    links(catalog),
  );
  const blocked = new Set([...privateMarks, ...covered, ...privateFromList]);
  for (const song of lib.songs) {
    if (song.privateTrack || song.privateList || song.inheritedLock) {
      blocked.add(song.id);
    }
  }
  for (const id of blocked) {
    const file = catalog?.native_ids?.[id]?.id;
    if (file) blocked.add(file);
  }
  for (const song of lib.songs) {
    if (song.fileId && blocked.has(song.id)) blocked.add(song.fileId);
  }
  return blocked;
}

// A track added on the website has its own names there and needs no file here.
function listedCredit({ id, credit }: Stored, blocked: Set<string>) {
  if (!credit || blocked.has(id)) return;
  const { title, artist, durationMs } = credit;
  if (!title || !artist || !titleKey(title) || !artistKeys(artist).size) return;
  if (!readable(title, artist)) return;
  return { title, artist, ...(durationMs && { durationMs }) };
}

/** Every file in this DJ's own Vault. */
export const vaultFiles = (folders: Folder[]) =>
  new Set(
    folders.flatMap(({ owner, entries }) =>
      owner === null ? entries.map((e) => e.id) : [],
    ),
  );

/** Private files that are in the Vault. The service never hears of any other. */
export function lockedFiles(
  lib: Library,
  folders: Folder[] = [],
  blocked = blockedTracks(lib),
) {
  const kept = [...(lib.catalog?.selecta_vault ?? []), ...vaultFiles(folders)];
  const locked = kept.filter((id) => blocked.has(id) && exact.test(id));
  return [...new Set(locked)].sort();
}

/** The unlocked tracks whose files are here. */
function unlockedSongs(lib: Library, blocked: Set<string>) {
  const bundled = new Set([...(lib.demos ?? []), ...(lib.practice ?? [])]);
  return lib.songs.filter(
    (song) =>
      exact.test(song.id) &&
      !bundled.has(song.id) &&
      !blocked.has(song.id) &&
      !(song.fileId && blocked.has(song.fileId)) &&
      song.path &&
      !song.unavailable &&
      !song.remote &&
      !song.roomContribution &&
      song.away === undefined &&
      !song.vaultEntry &&
      !song.friendPlay,
  );
}

// Never derive a credit from a path. An exact unlocked local copy is
// required even if Vault has another upload with a similar name.
function openFiles(lib: Library, blocked: Set<string>) {
  const playable = new Map<string, Credit & Tempo>();
  for (const song of unlockedSongs(lib, blocked)) {
    const info = credit(song);
    if (!info) continue;
    const { tagged, marks, key } = song;
    playable.set(song.id, {
      ...info,
      ...(tagged && { bpm: Math.round(marks.bpm * 100) / 100 }),
      ...(key && { key }),
    });
  }
  return playable;
}

/** A private playlist that can't name every file can hold any that isn't an
 * unlocked one here. Those stay closed until it can. */
export function doubtfulFiles(
  lib: Library,
  folders: Folder[],
  blocked = blockedTracks(lib),
) {
  if (!lib.catalog?.unread_lists?.length) return [];
  const open = openFiles(lib, blocked);
  const kept = [...(lib.catalog.selecta_vault ?? []), ...vaultFiles(folders)];
  const doubtful = kept.filter(
    (id) => exact.test(id) && !open.has(id) && !blocked.has(id),
  );
  return [...new Set(doubtful)].sort();
}

/** The files that aren't private here, whether or not this computer has them.
 * A track that can't be named now stays locked. Its old names would be back. */
export function unlockedFiles(
  lib: Library,
  files: Iterable<string>,
  tracks: Shareable[],
  blocked = blockedTracks(lib),
) {
  if (!lib.catalog || lib.catalog.unread_lists?.length) return [];
  const said = new Set(tracks.map((track) => track.fileSha));
  const open = openFiles(lib, blocked);
  for (const { id } of unlockedSongs(lib, blocked))
    if (!open.has(id)) said.add(id);
  const free = [...files].filter(
    (id) => exact.test(id) && !blocked.has(id) && !said.has(id),
  );
  return [...new Set(free)].sort();
}

export function checkedTracks(
  lib: Library,
  folders: Folder[],
  blocked = blockedTracks(lib),
) {
  if (!lib.catalog) return [];
  const playable = openFiles(lib, blocked);
  const sure = !lib.catalog.unread_lists?.length;
  const targets: Shareable[] = [];
  for (const folder of folders) {
    if (
      folder.owner !== null ||
      folder.name.split(" / ").includes("Selecta private")
    )
      continue;
    for (const e of folder.entries) {
      const entry =
        e.here === false
          ? sure && listedCredit(e, blocked)
          : playable.get(e.id);
      if (!entry) continue;
      targets.push({ ...entry, entryId: e.entry, fileSha: e.id });
    }
  }
  targets.sort((a, b) =>
    a.entryId < b.entryId ? -1 : a.entryId > b.entryId ? 1 : 0,
  );
  // A file can be in several folders. The service keeps one answer for it.
  const said = new Set<string>();
  return targets.filter(
    ({ fileSha }) => !said.has(fileSha) && said.add(fileSha),
  );
}

export async function fingerprint(values: unknown[]) {
  const hash = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(JSON.stringify(values)),
  );
  return Array.from(new Uint8Array(hash), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}

export function missingHistory(rows: readonly Song[]) {
  const missing = new Map<string, Reference>();
  for (const song of rows) {
    if (
      !song.unavailable ||
      song.privateTrack ||
      song.privateList ||
      song.inheritedLock ||
      song.friendPlay ||
      song.vaultEntry ||
      song.remote ||
      song.away ||
      song.roomContribution
    )
      continue;
    if (exact.test(song.id)) missing.set(song.id, { fileSha: song.id });
    else if (song.fileId && exact.test(song.fileId))
      missing.set(song.id, { fileSha: song.fileId });
    else if (song.id.startsWith("friend:")) {
      const ref = credit(song);
      if (ref && ref.durationMs) missing.set(song.id, ref);
    }
  }
  return missing;
}

export function missingTracks(lib: Library) {
  const missing = new Map<string, Reference>();
  const catalog = lib.catalog;
  if (!catalog) return missing;
  const blocked = blockedTracks(lib);
  const wanted = new Set(catalog.playlists.flatMap((list) => list.ids));
  for (const { link } of links(catalog))
    for (const list of link.lists) for (const id of list.ids) wanted.add(id);
  for (const list of catalog.additions ?? [])
    for (const row of list.rows) wanted.add(row.id);
  for (const song of lib.songs) {
    if (
      !wanted.has(song.id) ||
      !song.unavailable ||
      song.vaultEntry ||
      blocked.has(song.id) ||
      (song.fileId && blocked.has(song.fileId)) ||
      song.roomContribution ||
      song.remote
    )
      continue;
    if (exact.test(song.id)) missing.set(song.id, { fileSha: song.id });
    else if (song.fileId && exact.test(song.fileId))
      missing.set(song.id, { fileSha: song.fileId });
    // A row from another computer of this DJ waits for that one.
    else if (
      isPlaylistReference(song) ||
      (song.away === undefined && !setApart(song))
    ) {
      const info = credit(song);
      if (info) missing.set(song.id, info);
    }
  }
  return missing;
}

// A library change asks for every row again. Large streaming playlists would
// repeat dozens of requests, so keep each answer, also a miss, for a while.
type Answer = {
  copyId: string | null;
  until: number;
  changed?: number;
  problem?: string;
};
export type Answers = Map<string, Answer>;
const KEEP_ANSWER = 600_000;
const KEEP_FAILURE = 60_000;
const PAGE = 48;

export const playerArgs = ({ player }: FriendClient, formats?: string[]) =>
  formats && { player };
const answerKey = (friend: Friend, reference: Reference) =>
  JSON.stringify([friend.memberId, friend.incoming, reference]);

/** The next look says so on the row, unless another friend has the track. */
export function loadFailed(answers: Answers, friend: Friend, target: Target) {
  if (!target.reference) return;
  answers.set(answerKey(friend, target.reference), {
    copyId: null,
    until: Date.now() + KEEP_FAILURE,
    changed: friend.changed,
    problem: "Couldn’t load from " + friend.displayName + "’s Vault",
  });
}

export type Found = {
  rows: Map<string, Borrowed>;
  /** Why a row that might have a copy has none. */
  problems: Map<string, string>;
  /** Some questions got no answer. */
  again: boolean;
};
type Asked = [id: string, reference: Reference];

export async function findFriendCopies(
  client: FriendClient,
  access: Pick<Friends, "friends" | "formats">,
  missing: Map<string, Reference>,
  signal: AbortSignal,
  answers: Answers = new Map(),
  now = Date.now(),
) {
  const found: Found = { rows: new Map(), problems: new Map(), again: false };
  async function ask(friend: Friend, part: Asked[]) {
    const ownerId = friend.memberId;
    const references = part.map(([, reference]) => reference);
    const copies = await client.request<(string | null)[]>("match", {
      ownerId,
      references,
      ...playerArgs(client, access.formats),
    });
    if (copies.length !== part.length) throw Error("Incomplete answer");
    const { changed } = friend;
    references.forEach((reference, i) =>
      answers.set(answerKey(friend, reference), {
        copyId: copies[i] ?? null,
        until: now + KEEP_ANSWER,
        changed,
      }),
    );
  }
  for (const friend of access.friends) {
    if (friend.incoming === "off") continue;
    const answer = (reference: Reference) =>
      answers.get(answerKey(friend, reference));
    const wanted = [...missing].filter(([id]) => !found.rows.has(id));
    const rows = wanted.filter(([, reference]) => {
      const known = answer(reference);
      return !known || known.until <= now || known.changed !== friend.changed;
    });
    const silent = new Set<string>();
    for (let i = 0; i < rows.length; i += PAGE) {
      signal.throwIfAborted();
      const part = rows.slice(i, i + PAGE);
      try {
        // Without a connection every other page would wait for its own error.
        if (silent.size) throw Error("No answer");
        await ask(friend, part);
      } catch {
        signal.throwIfAborted();
        found.again = true;
        for (const [id] of part) silent.add(id);
      }
    }
    for (const [id, reference] of wanted) {
      const known = answer(reference);
      // An earlier copy is still the best guess when nobody answers.
      if (known?.copyId) {
        const target = {
          ownerId: friend.memberId,
          copyId: known.copyId,
          reference,
        };
        found.rows.set(id, { target, from: friend.displayName });
        found.problems.delete(id);
      } else if (known?.problem) found.problems.set(id, known.problem);
      else if (!known && silent.has(id))
        found.problems.set(
          id,
          "Couldn’t check " + friend.displayName + "’s Vault",
        );
    }
  }
  return found;
}
