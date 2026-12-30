import type { Library } from "./api";
import {
  blockedTracks,
  checkedTracks,
  fingerprint,
  publishCopies,
  type Friends,
  type FriendClient,
} from "./friend-vault.ts";
import type { Shelf } from "./vault-work";

type Check = {
  client: FriendClient;
  access: Friends;
  lib: Library;
  read: () => Promise<Shelf>;
  signal: AbortSignal;
  paused: boolean;
  prior?: string;
  remember: (proof: string) => void;
  progress?: (text: string) => void;
};

// The proof stays on this computer. Never tell the service the IDs of
// private tracks. A lock change withdraws the old edition before checking
// the shelf, even if background uploads have been paused.
export async function checkSharing(job: Check) {
  const { client, access, lib, signal, progress, paused } = job;
  const index = access.index;
  if (!lib.catalog || !access.enabled || (index && !index.here)) return false;
  const blocked = blockedTracks(lib);
  const stamp = blocked.size ? await fingerprint([...blocked].sort()) : "";
  signal.throwIfAborted();
  if (
    index?.active &&
    index.available &&
    stamp &&
    job.prior !== index.digest + stamp
  ) {
    progress?.("Withdrawing previous access…");
    await publishCopies(client, access, [], signal);
    return true;
  }
  if (paused) return false;
  progress?.("Checking shared tracks…");
  const shelf = await job.read();
  signal.throwIfAborted();
  if (!shelf.complete) throw Error("Check your whole Vault before sharing.");
  const tracks = checkedTracks(lib, shelf.folders, blocked);
  let updated = false;
  const digest = await publishCopies(client, access, tracks, signal, (n) => {
    updated = true;
    progress?.("Checking shared tracks · " + n + " of " + tracks.length);
  });
  if (digest) job.remember(digest + stamp);
  return updated;
}
