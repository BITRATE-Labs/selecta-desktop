// What the audience mic's button and meter say. No runtime imports, so
// Tests/mic-rules.test.mjs runs this in Node.
import type { Snapshot } from "./api";

export const micSolo = "Audience mic works in Solo for now.";

/** The footer button, or undefined when no microphone is chosen. */
export function audienceMic({
  audio,
  room,
}: Pick<Snapshot, "audio"> & { room?: { role: string } }) {
  const { choice, local, mic_error: error } = audio;
  if (!choice.microphone && choice.asio?.mic == null) return;
  const live = local.mic > 0;
  const blocked = !!room && room.role !== "solo";
  return {
    live,
    blocked,
    label: live ? "On air" : (error || "Audience mic").split(".")[0],
    hint: live
      ? "The audience hears you. Click to turn off."
      : blocked
        ? micSolo
        : error || "Talk to the audience",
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
