import type { UpdateState } from "./updates";

type Approval = {
  transfer: Promise<unknown> | undefined;
  /** Read the current selection, or nothing if the dialog withdrew consent. */
  approved: () => UpdateState | undefined;
  prepare: (digest: string) => Promise<unknown>;
  restart: () => Promise<void>;
};

/** Join any transfer and wait for the exact release the DJ clicked. */
export async function acceptUpdate(digest: string, request: Approval) {
  await request.transfer;
  const current = request.approved();
  if (
    current?.update?.digest !== digest ||
    current.deferred ||
    current.policy === "off"
  )
    return;
  if (!current.pending) await request.prepare(digest);
  // The window may have closed or changed versions while preparing.
  const ready = request.approved();
  if (ready?.pending && ready.update?.digest === digest)
    await request.restart();
}
