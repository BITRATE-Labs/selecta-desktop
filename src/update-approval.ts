import type { Snapshot } from "./api";
import { withPeople } from "./room-control.ts";

/** What leaving a room or closing Selecta would cut off. */
export const busyDesk = (s: Snapshot) =>
  !!s.record || s.view.board.decks.some((d) => d.playing);

function onAir(s: Snapshot, streaming: boolean | undefined) {
  if (streaming === undefined) return "Checking the stream";
  if (streaming) return "when the stream ends";
  if (s.obs) return "when sound to OBS stops";
  if (withPeople(s.room)) return "when you leave the room";
  return "";
}
const line = (what: string, when: string) =>
  !when || when.startsWith("Checking") ? when : what + " " + when;

/** Nothing takes bandwidth from an audience. */
export const transferHold = (s: Snapshot, streaming: boolean | undefined) =>
  line("Downloads", onAir(s, streaming));

/** Why Selecta doesn't restart yet. The desk refuses for the same reasons. */
export function restartHold(
  s: Snapshot,
  streaming: boolean | undefined,
  performing: boolean,
) {
  const { decks, sampler } = s.view.board;
  let when = "";
  if (decks.some((d) => d.playing || d.jog?.frames) || sampler?.mask)
    when = "when the music stops";
  else if (s.record)
    when = performing ? "when the set ends" : "when the recording ends";
  else if (s.review) when = "when you close the recording";
  else if (s.importing?.active) when = "when the import ends";
  return line("Restarts", when || onAir(s, streaming));
}
