import { send, type Song } from "./api";
import type { Room } from "./desk-snapshot";
import { sourceAccess } from "./playable-sources";
import { exactId } from "./rekordbox";
import type { Stored } from "./selecta-data";
import type { Moves } from "./selecta-vault";
import { refreshVault, vaultState } from "./vault-state";
import {
  type AccountCall,
  type Recipient,
  targetOf,
  stillHere,
} from "./share-contacts";
import type { Shelf } from "./vault-work";

export function canOffer(song: Song) {
  return (
    (song.vaultEntry ? song.vaultShareable : sourceAccess(song).canShare) &&
    !song.lockReason &&
    !song.room_row &&
    !song.roomContribution &&
    !song.supplier &&
    !song.privateTrack &&
    !song.inheritedLock &&
    !song.privateList &&
    !song.friendPlay
  );
}

export type TransferContext = {
  member: string;
  signal: AbortSignal;
  valid: () => void;
};
export async function vaultCall<T>(
  ctx: TransferContext,
  op: string,
  fields: object = {},
): Promise<T> {
  ctx.valid();
  const data = await send<T>("selecta_vault", {
    op,
    member: ctx.member,
    ...fields,
  });
  ctx.valid();
  return data;
}
export function requireAccount(member: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const current = vaultState();
  if (current.member !== member || current.friendAccess !== "edit")
    throw Error("The Selecta account changed.");
}

export async function currentShelf(ctx: TransferContext) {
  ctx.valid();
  if (vaultState().member !== ctx.member)
    throw Error("Sign in to Selecta with Vault access.");
  const shelf = await refreshVault();
  ctx.valid();
  return shelf;
}

export type Copy = { id: string; entry?: string; size: number };
function available(
  shelf: Shelf,
  id: string,
  entry?: string,
): Stored | undefined {
  for (const f of shelf.folders) {
    if (f.owner != null) continue;
    const stored = f.entries.find(
      (t) => t.id === id && t.shareable && (!entry || t.entry === entry),
    );
    if (stored) return stored;
  }
}
export type Review = {
  ready: { id: string; name: string; size: number }[];
  skipped: { id: string; reason: string }[];
};
export async function prepareCopy(
  ctx: TransferContext,
  song: Song,
): Promise<Copy> {
  if (!canOffer(song)) throw Error("Choose an unlocked track of your own.");
  const id = song.vaultEntry
    ? (song.fileId ?? song.id)
    : await exactId(song.id);
  if (!/^(?!0{64})[0-9a-f]{64}$/.test(id))
    throw Error("Choose a track with a local file or Vault copy.");
  const shelf = await currentShelf(ctx);
  const existing = available(shelf, id, song.vaultEntry);
  if (existing) return { id, entry: existing.entry, size: existing.size };
  if (song.vaultEntry || !shelf.complete)
    throw Error("Refresh the Vault to check this track.");
  const review = await vaultCall<Review>(ctx, "review", { ids: [id] });
  if (!review.ready.some((row) => row.id === id))
    throw Error(
      "This copy cannot be shared. Check the file and its privacy settings.",
    );
  return { id, size: review.ready[0].size };
}

function pause(signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", abort);
      resolve();
    }, 600);
    const abort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    signal.addEventListener("abort", abort, { once: true });
  });
}
async function upload(ctx: TransferContext, id: string) {
  let work = await vaultCall<Moves>(ctx, "keep", { ids: [id], alone: false });
  while (work.running) {
    await pause(ctx.signal);
    work = await vaultCall<Moves>(ctx, "status");
  }
  const file = available(await currentShelf(ctx), id);
  if (!file) throw Error("The upload hasn’t finished. Check Vault transfers.");
  return file.entry;
}
export async function grantCopy(
  ctx: TransferContext & {
    ask: AccountCall;
    room: () => Room | null | undefined;
    beforeSend?: () => Promise<void>;
  },
  copy: Copy,
  recipient: Recipient,
) {
  const check = () => {
    ctx.valid();
    if (recipient.contact && !stillHere(ctx.room(), recipient.contact))
      throw Error(
        "That DJ left or changed accounts. Choose a recipient again.",
      );
  };
  check();
  const entryId = copy.entry ?? (await upload(ctx, copy.id));
  await ctx.beforeSend?.();
  check();
  const reply = await ctx.ask<{ shareId: string }>("friend_track_share", {
    args: { entryId, fileSha: copy.id, target: targetOf(recipient) },
  });
  if (!reply?.shareId) throw Error("Check who has access before trying again.");
  return { entryId, shareId: reply.shareId };
}
