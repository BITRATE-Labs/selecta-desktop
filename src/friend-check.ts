import type { Library } from "./api";
import {
  blockedTracks,
  checkedTracks,
  doubtfulFiles,
  fingerprint,
  lockedFiles,
  vaultFiles,
  type FriendClient,
  type Friends,
  type Shareable,
} from "./friend-vault.ts";
import type { Shelf } from "./vault-work";

/** What the service has heard from this computer. Only an answer proves it. */
export type Told = {
  version: number;
  /** The newest request of this Vault that this computer has heard of. */
  turn: number;
  /** What was last said about a file, by file. */
  files: Map<string, string>;
  /** Said, and not taken. Another computer locks these. */
  refused: Set<string>;
  /** Files this computer may keep locked, also since an earlier version. */
  locks: Set<string>;
  /** When all of it was said, and when a check last ended. */
  since: number;
  checked: number;
};
export const nothingTold = (): Told => ({
  version: -1,
  turn: 0,
  files: new Map(),
  refused: new Set(),
  locks: new Set(),
  since: 0,
  checked: 0,
});
type Check = {
  client: FriendClient;
  access: Friends;
  lib: Library;
  read: () => Promise<Shelf>;
  signal: AbortSignal;
  paused: boolean;
  told: Told;
  /** The open tracks said at the last check, to stay quiet after a restart. */
  proof?: string;
  remember: (proof: string) => void;
};
const HOUR = 3600_000;
const WEEK = 7 * 24 * HOUR;
const PRIVATE = "private";
/** Locked because a private row may be this file. */
const UNSURE = "unsure";
const stamp = (track: Shareable) => JSON.stringify(track);

function proven(proof: string | undefined, digest: string) {
  const [said, at, ...refused] = proof?.split(" ") ?? [];
  if (said === digest && Date.now() - Number(at) < WEEK)
    return { at: Number(at), refused: new Set(refused) };
}

/** What was said counts in one version of the access. Once a week everything
 * is said again, which repairs whatever got lost. */
function renew(told: Told, { version, turn }: Friends) {
  if (version > told.version || Date.now() - told.since > WEEK) {
    told.version = Math.max(version, told.version);
    told.since = Date.now();
    told.files.clear();
    told.refused.clear();
  }
  told.turn = Math.max(turn, told.turn);
}

/** Says something and keeps what the service made of it. `closed` collects
 * the files that a lock closed besides its own. */
function sender(job: Check, closed: Set<string>) {
  const { client, access, signal, told } = job;
  const { files, refused, locks } = told;
  return async (locked: string[], tracks: Shareable[], doubt?: boolean) => {
    signal.throwIfAborted();
    const open = tracks.map((track) => track.fileSha);
    // Until the answer arrives nobody knows what the service took.
    for (const id of [...locked, ...open]) files.delete(id);
    for (const id of locked) locks.add(id);
    if (locked.length || open.length) job.remember("");
    const { version, turn } = told;
    const answer = await client.request<{
      version: number;
      turn: number;
      skipped: string[];
      held?: boolean;
      more?: boolean;
    }>("tracks", { version, turn, locked, tracks, doubt });
    told.version = answer.version;
    told.turn = answer.turn;
    for (const id of open) locks.delete(id);
    // That only took locks back. The tracks are said once it isn't held.
    if (answer.held) {
      if (access.held) return answer;
      throw Error("Another computer shares its list.");
    }
    const skipped = new Set(answer.skipped);
    for (const id of locked) files.set(id, doubt ? UNSURE : PRIVATE);
    for (const track of tracks) files.set(track.fileSha, stamp(track));
    for (const id of [...locked, ...open])
      if (skipped.has(id)) refused.add(id);
      else refused.delete(id);
    // A lock closes other encodings too, and one that wasn't kept is said
    // again. So is a refused track, but only after a restart.
    if (locked.length)
      for (const id of skipped) {
        files.delete(id);
        closed.add(id);
      }
    if (open.length) told.checked = Date.now();
    return answer;
  };
}

/**
 * Tells the service what changed: first the locks, then the open tracks. A
 * file that isn't mentioned stays as it was, so a deleted copy, a drive that
 * isn't connected or an interrupted check takes nothing from a friend.
 */
export async function checkSharing(job: Check) {
  const { client, access, lib, signal, told } = job;
  if (!lib.catalog || !access.formats) return;
  const { files, refused } = told;
  renew(told, access);
  const first = !files.size;
  const closed = new Set<string>();
  const blocked = blockedTracks(lib);
  const send = sender(job, closed);
  const lock = async (ids: string[], doubt?: true) => {
    const word = doubt ? UNSURE : PRIVATE;
    const fresh = ids.filter((id) => files.get(id) !== word);
    for (let i = 0; i < fresh.length; i += 200)
      await send(fresh.slice(i, i + 200), [], doubt);
  };
  const open = async (tracks: Shareable[]) => {
    for (let i = 0; i < tracks.length; i += 48)
      await send([], tracks.slice(i, i + 48));
  };

  // A lock doesn't wait for the shelf, a paused sync or sharing to go on.
  await lock(lockedFiles(lib, [], blocked));
  const waits = job.paused || !access.enabled;
  const unread = !!lib.catalog.unread_rows?.length;
  // After signing in only the shelf knows which locked files are in the Vault.
  if (waits && !unread && (lib.catalog.selecta_vault?.length || !blocked.size))
    return;
  const { folders, complete } = await job.read();
  signal.throwIfAborted();
  const locked = lockedFiles(lib, folders, blocked);
  await lock(locked);
  await lock(doubtfulFiles(lib, folders, blocked) ?? [], true);
  if (waits) return;
  if (access.doubt && !unread) {
    for (const [id, word] of files) if (word === UNSURE) files.delete(id);
    while ((await send([], [], false)).more);
  }
  const tracks = checkedTracks(lib, folders, blocked);
  if (access.held) return open(tracks.filter((t) => told.locks.has(t.fileSha)));
  // What leaves the Vault is closed there, and said again once it is back.
  const kept = vaultFiles(folders);
  if (complete)
    for (const id of files.keys()) if (!kept.has(id)) files.delete(id);
  const said = () => fingerprint([client.member, told.version, locked, tracks]);
  const before = first ? proven(job.proof, await said()) : undefined;
  // Only open tracks. A new sign-in has to say its locks itself.
  if (before) {
    told.since = before.at;
    for (const track of tracks)
      if (!before.refused.has(track.fileSha) && !closed.has(track.fileSha))
        files.set(track.fileSha, stamp(track));
  }
  await open(tracks.filter((t) => files.get(t.fileSha) !== stamp(t)));
  if (!complete) return;
  // An older app on another computer may take over once this one stops looking.
  if (Date.now() - told.checked > 6 * HOUR) {
    await send([], []);
    told.checked = Date.now();
  }
  job.remember([await said(), told.since, ...refused].join(" "));
}
