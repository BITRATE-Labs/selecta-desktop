import type { Snapshot } from "./api";
import type { UpdateState } from "./updates";
import { withPeople } from "./room-control.ts";

/** Match the native desk again before closing. A newly started deck or take
 * is never covered by an earlier confirmation. */
export function localSession(s: Snapshot) {
  if (!s.record && !s.view.board.decks.some((d) => d.playing)) return;
  return {
    decks: s.view.board.decks.map((d) => [d.id, d.rev, d.starts, d.playing]),
    recording: s.record
      ? [s.recordings?.active, !!s.recordings?.automatic]
      : null,
  };
}

export function updateBlock(s: Snapshot, streaming: boolean | undefined) {
  if (streaming === undefined) return "Checking stream status…";
  if (streaming) return "Stop the stream before updating.";
  if (s.review) return "Return to the decks before updating.";
  if (withPeople(s.room)) return "Leave the room before updating.";
  if (s.importing?.active)
    return "Finish or cancel the import before updating.";
  if (s.record && !s.recordings?.active) return "Checking recording status…";
  return "";
}

type Approval = {
  transfer: Promise<unknown> | undefined;
  /** Stage while playing or recording. Ask separately before restarting. */
  duringSession?: boolean;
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
    (current.deferred && !request.duringSession) ||
    current.policy === "off"
  )
    return;
  if (!current.pending) await request.prepare(digest);
  // The window may have closed or changed versions while preparing.
  const ready = request.approved();
  if (
    !request.duringSession &&
    ready?.pending &&
    ready.policy !== "off" &&
    ready.update?.digest === digest
  )
    await request.restart();
}
