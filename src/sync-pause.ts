import type { Moves } from "./selecta-vault";

export type Reason =
  | "private"
  | "stored"
  | "missing"
  | "format"
  | "large"
  | "long"
  | "full"
  | "refused";
/** A track the desktop left out, and its own words for a refusal. */
export type Skip = { id: string; name: string; reason: Reason; note?: string };
export type FileBatch =
  { op: "get"; entries: string[] } | { op: "keep"; ids: string[] };
export type Batch = {
  up: boolean;
  number: number;
  total: number;
  candidates: number;
};
export type FileProgress = {
  count: number;
  complete: number;
  failed: number;
  up?: boolean;
  currentBytes?: number;
  currentSize?: number;
};

// The plan counts candidates. Only the native queue knows which files
// actually need to transfer. Both views report that queue, never i + 1.
export function transferLabel(batch?: Batch, progress?: FileProgress) {
  const up = progress?.up ?? batch?.up;
  const parts = [up ? "Uploading to Vault" : "Downloading from Vault"];
  if (batch && batch.total > 1)
    parts.push("Batch " + batch.number + " of " + batch.total);
  if (progress && progress.count > 0) {
    const { count, complete, failed, currentBytes, currentSize } = progress;
    parts.push(
      complete +
        " of " +
        count +
        (count === 1 ? " file" : " files") +
        " complete",
    );
    if (failed) parts.push(failed + " failed");
    if (currentSize && currentBytes && currentBytes <= currentSize)
      parts.push(
        Math.floor((100 * currentBytes) / currentSize) + "% of current file",
      );
  }
  return parts.join(" · ");
}
type TransferRequest =
  (FileBatch & { sync: true }) | { op: "status" | "continue_sync" };

// A session pause never changes a saved plan. Park each caller between units
// of work and let Stop or account changes cancel it without waiting for Resume.
let paused = false;
const waiting = new Set<() => void>();
export function pauseChecks(value: boolean) {
  paused = value;
  if (!paused) for (const wake of waiting) wake();
}

export async function checkpoint(signal: AbortSignal) {
  while (paused) {
    signal.throwIfAborted();
    await new Promise<void>((resolve) => {
      const wake = () => {
        waiting.delete(wake);
        signal.removeEventListener("abort", wake);
        resolve();
      };
      waiting.add(wake);
      signal.addEventListener("abort", wake, { once: true });
    });
  }
  signal.throwIfAborted();
}

// File bytes describe the current item, not the fraction of a playlist
// or library that has finished.
export function transferNote({ transfers }: Moves, batch?: Batch) {
  const file = transfers.find((t) => t.step === "working");
  if (!file && !batch) return;
  return transferLabel(batch, {
    up: file?.up,
    count: transfers.length,
    complete: transfers.filter((t) => t.step === "done").length,
    failed: transfers.filter((t) => t.step === "failed").length,
    currentSize: file?.size,
    currentBytes: file?.done,
  });
}

// Starting a transfer usually waits for the entire batch. The native worker
// returns early on pause, releasing the account lock and retaining its queue.
export async function syncTransfer(
  signal: AbortSignal,
  job: FileBatch,
  send: (request: TransferRequest) => Promise<Moves>,
  message: (text: string) => void,
  batch?: Batch,
) {
  await checkpoint(signal);
  let moves = await send({ ...job, sync: true });
  // Only the first answer names what never joined the queue.
  const { skipped } = moves;
  while (moves.running || moves.held) {
    await checkpoint(signal);
    if (moves.running) {
      const note = transferNote(moves, batch);
      if (note) message(note);
      await new Promise((resolve) => setTimeout(resolve, 500));
      await checkpoint(signal);
      moves = await send({ op: "status" });
    } else {
      moves = await send({ op: "continue_sync" });
    }
  }
  signal.throwIfAborted();
  return { ...moves, skipped };
}
