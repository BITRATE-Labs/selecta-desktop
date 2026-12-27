// What the audience mic's button and meter say. No runtime imports, so
// Tests/mic-rules.test.mjs runs this in Node.
import type { Room, Snapshot } from "./api";

function otherSpeaker(room: Room | undefined, view: Snapshot["view"]) {
  const who = room?.online ? view.board.mic?.who : undefined;
  // The room has one audience mic. Any DJ may turn it off.
  return !!room && who !== room.role ? who : undefined;
}

function hasMicrophone({ choice }: Snapshot["audio"]) {
  return !!choice.microphone || choice.asio?.mic != null;
}

/** The footer button, or undefined with no microphone chosen and nobody else
 *  on air. */
export function audienceMic({
  audio,
  room,
  view,
}: Pick<Snapshot, "audio" | "view"> & { room?: Room }) {
  const { choice, local, mic_error: error } = audio;
  const people = room?.group?.people;
  if (people?.some((p) => p.role === room!.role && p.access === "listener"))
    return;
  const other = otherSpeaker(room, view);
  if (!other && !hasMicrophone(audio)) return;
  const live = !other && local.mic > 0;
  return {
    live,
    other,
    label: live ? "On air" : (error || "Audience mic").split(".")[0],
    hint: live || other ? "Turn off" : error,
    // The cue mix on the main speakers is a loop back into the mic.
    loud: !!local.mic_cue && !!choice.speaker_cue && !audio.separate,
    // One click goes on air the way it last did. 2 is Talkover.
    mode: audio.mic_mode ?? 2,
  };
}

/** The meter's fill from -60 dB to full scale, after the Mic level slider. */
export const micFill = (peak: number, level: number) =>
  peak * level > 0
    ? Math.min(1, Math.max(0, 1 + Math.log10(peak * level) / 3))
    : 0;
