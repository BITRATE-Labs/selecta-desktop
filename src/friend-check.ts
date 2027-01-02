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
  unlockedFiles,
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
/** Also of a file that a private row may be. */
const PRIVATE = "private";
const UNLOCKED = "unlocked";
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

type Said = { locked?: string[]; unlocked?: string[]; tracks?: Shareable[] };
/** Says something and keeps what the service made of it. `closed` collects
 * the files that a lock closed besides its own. */
function sender(job: Check, closed: Set<string>) {
  const { client, signal, told } = job;
  const { files, refused, locks } = told;
  return async ({ locked = [], unlocked = [], tracks = [] }: Said) => {
    signal.throwIfAborted();
    const open = tracks.map((track) => track.fileSha);
    const named = [...locked, ...unlocked, ...open];
    // Until the answer arrives nobody knows what the service took.
    for (const id of named) files.delete(id);
    for (const id of locked) locks.add(id);
    if (named.length) job.remember("");
    const { version, turn } = told;
    const answer = await client.request<{
      version: number;
      turn: number;
      skipped: string[];
      held?: boolean;
    }>("tracks", { version, turn, locked, unlocked, tracks });
    told.version = answer.version;
    told.turn = answer.turn;
    if (answer.held) throw Error("Another computer shares its list.");
    for (const id of [...unlocked, ...open]) locks.delete(id);
    const skipped = new Set(answer.skipped);
    for (const id of locked) files.set(id, PRIVATE);
    for (const id of unlocked) files.set(id, UNLOCKED);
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
  };
}
async function pages<T>(
  all: T[],
  size: number,
  say: (p: T[]) => Promise<void>,
) {
  for (let i = 0; i < all.length; i += size) await say(all.slice(i, i + size));
}

/**
 * Tells the service what changed: first the locks, then the open tracks. A
 * file that isn't mentioned stays as it was, so a deleted copy, a drive that
 * isn't connected or an interrupted check takes nothing from a friend.
 */
export async function checkSharing(job: Check) {
  const { client, access, lib, signal, told } = job;
  if (!lib.catalog || !access.formats) return;
  const { files, refused, locks } = told;
  renew(told, access);
  const first = !files.size;
  const closed = new Set<string>();
  const blocked = blockedTracks(lib);
  const send = sender(job, closed);
  const lock = (ids: string[]) => {
    const fresh = ids.filter((id) => files.get(id) !== PRIVATE);
    return pages(fresh, 200, (locked) => send({ locked }));
  };
  // Without this its locks would stay on files it doesn't have.
  const unlock = (ids: string[]) => {
    if (!access.locks && !locks.size) return;
    const fresh = ids.filter((id) => (files.get(id) ?? PRIVATE) === PRIVATE);
    return pages(fresh, 200, (unlocked) => send({ unlocked }));
  };

  // A lock doesn't wait for the shelf, a paused sync or sharing to go on.
  await lock(lockedFiles(lib, [], blocked));
  const waits = job.paused || !access.enabled;
  const unread = !!lib.catalog.unread_lists?.length;
  // After signing in only the shelf knows which locked files are in the Vault.
  if (waits && !unread && (lib.catalog.selecta_vault?.length || !blocked.size))
    return;
  const { folders, complete } = await job.read();
  signal.throwIfAborted();
  const locked = [
    ...lockedFiles(lib, folders, blocked),
    ...doubtfulFiles(lib, folders, blocked),
  ];
  await lock(locked);
  if (waits) return;
  const tracks = checkedTracks(lib, folders, blocked);
  const kept = vaultFiles(folders);
  const free = (ids: Iterable<string>) =>
    unlockedFiles(lib, ids, tracks, blocked);
  if (access.held)
    return unlock([
      ...tracks.map((track) => track.fileSha),
      ...free([...kept, ...locks]),
    ]);
  // What leaves the Vault is closed there, and said again once it is back.
  if (complete)
    for (const id of files.keys()) if (!kept.has(id)) files.delete(id);
  const rest = free(kept);
  const said = () =>
    fingerprint([client.member, told.version, locked, tracks, rest]);
  const before = first ? proven(job.proof, await said()) : undefined;
  // Only what isn't locked. A new sign-in has to say its locks itself.
  if (before) {
    told.since = before.at;
    for (const track of tracks)
      if (!before.refused.has(track.fileSha) && !closed.has(track.fileSha))
        files.set(track.fileSha, stamp(track));
    for (const id of rest) files.set(id, UNLOCKED);
  }
  await unlock([...new Set([...rest, ...free(locks)])]);
  await pages(
    tracks.filter((t) => files.get(t.fileSha) !== stamp(t)),
    48,
    (tracks) => send({ tracks }),
  );
  if (!complete) return;
  // An older app on another computer may take over once this one stops looking.
  if (Date.now() - told.checked > 6 * HOUR) {
    await send({});
    told.checked = Date.now();
  }
  job.remember([await said(), told.since, ...refused].join(" "));
}
