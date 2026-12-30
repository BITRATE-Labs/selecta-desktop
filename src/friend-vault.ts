import type { Library, Song, Side } from "./api";
import type { Folder } from "./selecta-data";
import { links, privateTracks } from "./library-catalog.ts";
import {
  fileIdPattern as exact,
  isPlaylistReference,
} from "./playlist-recording.ts";

export type Access = "off" | "matches" | "browse";
export type Friend = {
  memberId: string;
  displayName: string;
  mode: Access;
  override: Access | null;
  incoming: Access;
};
type Publication = {
  digest: string;
  total: number;
  processed: number;
  available: number;
  checkedAt: number;
  here: boolean;
  active: boolean;
};
export type Friends = {
  all: Access;
  enabled: boolean;
  version: number;
  revision: number;
  friends: Friend[];
  index: Publication | null;
};
export type AccessChange =
  { all: Access } | { memberId: string; mode: Access | null } | { stop: true };
type Credit = {
  title: string;
  artist: string;
  isrc?: string;
  durationMs?: number;
};
type Shareable = Credit & { entryId: string; fileSha: string };
type Reference = Credit | { fileId: string } | { fileSha: string };
export type Target = { ownerId: string; copyId: string; reference?: Reference };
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
};
export type FriendPage = { tracks: FriendTrack[]; cursor: string | null };
export type FriendClient = {
  room?: <T>(
    operation: "list" | "update" | "identify" | "request",
    args: object,
  ) => Promise<T>;
  request: <T>(
    operation: "list" | "match" | "state" | "set" | "refresh",
    args: object,
  ) => Promise<T>;
  play: (side: Side, target: Target) => Promise<Song>;
  discard: (id: string) => void;
};

function credit(s: Song): Credit | undefined {
  const artist = s.artist.trim(),
    name = s.title.trim(),
    mix = s.meta?.Mix?.trim();
  const words = (v: string) =>
    v
      .normalize("NFC")
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]/gu, "");
  const title =
    mix && words(mix) !== "originalmix" && !words(name).endsWith(words(mix))
      ? name + " (" + mix + ")"
      : name;
  if (
    !words(title).replace(/originalmix$/, "") ||
    !words(artist) ||
    words(artist) === "unknownartist" ||
    words(title) === "unknowntitle"
  )
    return;
  if (
    title.length > 300 ||
    artist.length > 300 ||
    /[\p{Cc}\p{Bidi_Control}]/u.test(title + artist)
  )
    return;
  const isrc = s.meta?.ISRC?.replace(/-/g, "").toUpperCase();
  const durationMs = Math.round(Number(s.meta?.TotalTime) * 1000);
  return {
    title,
    artist,
    ...(isrc && /^[A-Z]{2}[A-Z\d]{3}\d{7}$/.test(isrc) && { isrc }),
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

// Never derive a credit from a path. An exact unlocked local copy is
// required even if Vault has another upload with a similar name.
export function checkedTracks(
  lib: Library,
  folders: Folder[],
  blocked = blockedTracks(lib),
) {
  if (!lib.catalog) return [];
  const playable = new Map<string, Credit>();
  const bundled = new Set([...(lib.demos ?? []), ...(lib.practice ?? [])]);
  for (const song of lib.songs) {
    if (
      !exact.test(song.id) ||
      bundled.has(song.id) ||
      blocked.has(song.id) ||
      (song.fileId && blocked.has(song.fileId)) ||
      !song.path ||
      song.unavailable ||
      song.remote ||
      song.roomContribution ||
      song.away !== undefined ||
      song.vaultEntry ||
      song.friendPlay
    )
      continue;
    const info = credit(song);
    if (info) playable.set(song.id, info);
  }
  const targets: Shareable[] = [];
  for (const folder of folders) {
    if (
      folder.owner !== null ||
      folder.name.split(" / ").includes("Selecta private")
    )
      continue;
    for (const e of folder.entries) {
      if (e.here === false) continue;
      const entry = playable.get(e.id);
      if (!entry) continue;
      targets.push({ ...entry, entryId: e.entry, fileSha: e.id });
    }
  }
  return targets.sort((a, b) =>
    a.entryId < b.entryId ? -1 : a.entryId > b.entryId ? 1 : 0,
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

export async function publishCopies(
  client: FriendClient,
  state: Friends,
  tracks: Shareable[],
  signal: AbortSignal,
  progress?: (n: number) => void,
) {
  if (!state.enabled || (state.index && !state.index.here)) return;
  const digest = await fingerprint(tracks);
  const total = tracks.length;
  const same = state.index?.digest === digest && state.index.total === total;
  if (
    same &&
    state.index?.active &&
    Date.now() - state.index.checkedAt < 6 * 3600_000
  )
    return digest;
  let offset = same ? (state.index?.processed ?? 0) : 0,
    version = state.version;
  do {
    signal.throwIfAborted();
    const batch = tracks.slice(offset, offset + 48);
    const result = await client.request<{ version: number; processed: number }>(
      "refresh",
      {
        expectedRevision: state.revision,
        expectedVersion: version,
        digest,
        total,
        offset,
        tracks: batch,
      },
    );
    if (
      result.processed !== offset + batch.length ||
      !Number.isSafeInteger(result.version)
    )
      throw Error("Check friend access again.");
    offset = result.processed;
    version = result.version;
    progress?.(offset);
  } while (offset < total);
  return digest;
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
    else if (isPlaylistReference(song)) {
      const info = credit(song);
      if (info) missing.set(song.id, info);
    }
  }
  return missing;
}

// A library change asks for every row again. Large streaming playlists would
// repeat dozens of requests, so keep each answer, also a miss, for a while.
export type Answers = Map<string, { copyId: string | null; until: number }>;
const KEEP_ANSWER = 600_000;

export async function findFriendCopies(
  client: FriendClient,
  people: Friend[],
  missing: Map<string, Reference>,
  signal: AbortSignal,
  answers: Answers = new Map(),
  now = Date.now(),
) {
  const result = new Map<string, Borrowed>();
  for (const friend of people) {
    if (friend.incoming === "off") continue;
    const ownerId = friend.memberId;
    const key = (reference: Reference) =>
      JSON.stringify([ownerId, friend.incoming, reference]);
    const accept = (id: string, reference: Reference, copyId: string | null) =>
      copyId &&
      result.set(id, {
        target: { ownerId, copyId, reference },
        from: friend.displayName,
      });
    const rows = [...missing.entries()].filter(([id, reference]) => {
      if (result.has(id)) return false;
      const known = answers.get(key(reference));
      if (!known || known.until <= now) return true;
      accept(id, reference, known.copyId);
      return false;
    });
    for (let i = 0; i < rows.length; i += 16) {
      signal.throwIfAborted();
      const part = rows.slice(i, i + 16);
      const references = part.map(([, ref]) => ref);
      const matches = await client.request<(string | null)[]>("match", {
        ownerId,
        references,
      });
      if (matches.length !== part.length) throw Error("Refresh friend access.");
      part.forEach(([id, reference], j) => {
        const copyId = matches[j] ?? null;
        answers.set(key(reference), { copyId, until: now + KEEP_ANSWER });
        accept(id, reference, copyId);
      });
    }
  }
  return result;
}
