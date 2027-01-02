import type { Library } from "./api";
import {
  blockedTracks,
  checkedTracks,
  fingerprint,
  lockedFiles,
  type FriendClient,
  type Friends,
  type Shareable,
} from "./friend-vault.ts";
import type { Shelf } from "./vault-work";

/** What the service has heard from this computer, by file. It is filled as
 * answers arrive, so an interrupted check goes on where it stopped. */
export type Told = {
  version: number;
  files: Map<string, string>;
  /** Said, and not taken. Another computer locks these. */
  refused: Set<string>;
};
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
const WEEK = 7 * 24 * 3600_000;
const PRIVATE = "private";
const stamp = (track: Shareable) => JSON.stringify(track);

function proven(proof: string | undefined, digest: string) {
  const [said, at, ...refused] = proof?.split(" ") ?? [];
  // Once a week everything is said again, which repairs whatever got lost.
  if (said === digest && Date.now() - Number(at) < WEEK)
    return { at, refused: new Set(refused) };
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
  // What was said about open tracks counts in one version of the access.
  if (access.version > told.version) {
    told.version = access.version;
    files.clear();
    refused.clear();
  }
  const first = !files.size;
  const closed = new Set<string>();
  const blocked = blockedTracks(lib);
  const send = async (locked: string[], tracks: Shareable[]) => {
    signal.throwIfAborted();
    const { version } = told;
    const answer = await client.request<{ version: number; skipped: string[] }>(
      "tracks",
      { version, locked, tracks },
    );
    told.version = answer.version;
    const skipped = new Set(answer.skipped);
    for (const id of locked) files.set(id, PRIVATE);
    for (const track of tracks) files.set(track.fileSha, stamp(track));
    for (const id of [...locked, ...tracks.map((track) => track.fileSha)])
      if (skipped.has(id)) refused.add(id);
      else refused.delete(id);
    // A lock closes other encodings too, and one that wasn't kept is said
    // again. So is a refused track, but only after a restart.
    if (locked.length)
      for (const id of skipped) {
        files.delete(id);
        closed.add(id);
      }
  };
  const lock = async (ids: string[]) => {
    const fresh = ids.filter((id) => files.get(id) !== PRIVATE);
    for (let i = 0; i < fresh.length; i += 200)
      await send(fresh.slice(i, i + 200), []);
  };

  // A lock doesn't wait for the shelf, a paused sync or sharing to go on.
  await lock(lockedFiles(lib, [], blocked));
  const waits = job.paused || !access.enabled || access.held;
  // After signing in only the shelf knows which locked files are in the Vault.
  if (waits && (lib.catalog.selecta_vault?.length || !blocked.size)) return;
  const { folders, complete } = await job.read();
  signal.throwIfAborted();
  const locked = lockedFiles(lib, folders, blocked);
  await lock(locked);
  if (waits) return;
  const tracks = checkedTracks(lib, folders, blocked);
  const said = () => fingerprint([client.member, told.version, locked, tracks]);
  const before = first ? proven(job.proof, await said()) : undefined;
  // Only open tracks. A new sign-in has to say its locks itself.
  if (before)
    for (const track of tracks)
      if (!before.refused.has(track.fileSha) && !closed.has(track.fileSha))
        files.set(track.fileSha, stamp(track));
  const fresh = tracks.filter((t) => files.get(t.fileSha) !== stamp(t));
  for (let i = 0; i < fresh.length; i += 48)
    await send([], fresh.slice(i, i + 48));
  const at = before?.at ?? Date.now();
  if (complete) job.remember([await said(), at, ...refused].join(" "));
}
