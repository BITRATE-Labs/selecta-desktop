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
  /** Everything said at the last check, to stay quiet after a restart. */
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
  const { version } = access;
  if (!lib.catalog || !access.enabled || !access.formats) return;
  if (told.version !== version) {
    told.version = version;
    told.files.clear();
    told.refused.clear();
  }
  const { files, refused } = told;
  const first = !files.size;
  const blocked = blockedTracks(lib);
  const send = async (locked: string[], tracks: Shareable[]) => {
    signal.throwIfAborted();
    const answer = await client.request<{ skipped: string[] }>("tracks", {
      version,
      locked,
      tracks,
    });
    const skipped = new Set(answer.skipped);
    for (const id of locked) files.set(id, PRIVATE);
    for (const track of tracks) files.set(track.fileSha, stamp(track));
    for (const id of [...locked, ...tracks.map((track) => track.fileSha)])
      if (skipped.has(id)) refused.add(id);
      else refused.delete(id);
    // A lock closes other encodings too, and one that wasn't kept is said
    // again. So is a refused track, but only after a restart.
    if (locked.length) for (const id of skipped) files.delete(id);
  };
  const lock = async (ids: string[]) => {
    const fresh = ids.filter((id) => files.get(id) !== PRIVATE);
    for (let i = 0; i < fresh.length; i += 200)
      await send(fresh.slice(i, i + 200), []);
  };
  const digest = (locked: string[], tracks: Shareable[]) =>
    fingerprint([client.member, version, locked, tracks]);

  // A lock doesn't wait for the shelf, or for a paused sync.
  await lock(lockedFiles(lib, [], blocked));
  if (job.paused) return;
  const { folders, complete } = await job.read();
  signal.throwIfAborted();
  const locked = lockedFiles(lib, folders, blocked);
  const tracks = checkedTracks(lib, folders, blocked);
  const said = await digest(locked, tracks);
  const before = first ? proven(job.proof, said) : undefined;
  if (before) {
    for (const id of locked)
      if (!before.refused.has(id)) files.set(id, PRIVATE);
    for (const track of tracks)
      if (!before.refused.has(track.fileSha))
        files.set(track.fileSha, stamp(track));
  }
  await lock(locked);
  const fresh = tracks.filter((t) => files.get(t.fileSha) !== stamp(t));
  for (let i = 0; i < fresh.length; i += 48)
    await send([], fresh.slice(i, i + 48));
  const at = before?.at ?? Date.now();
  if (complete) job.remember([said, at, ...refused].join(" "));
}
