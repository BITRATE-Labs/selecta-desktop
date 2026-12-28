import { send, type Snapshot } from "./api";

async function setPaused(paused: boolean) {
  await send("stems", { action: "pause_work", paused });
  window.dispatchEvent(new Event("desk-changed"));
}

function progress(stems: Snapshot["stems"]) {
  if (!stems?.available) return "Studio unavailable";
  if (stems.paused)
    return stems.activity ? "Finishing current section" : "Paused";
  if (stems.activity) {
    const cpu = stems.activity.cpu;
    return cpu == null ? "Generating" : `Generating · ${cpu}% CPU`;
  }
  const next = stems.decks.find((d) => d?.preparing);
  if (!next) return "Idle";
  if (next.paused) return "Waiting for sound load to fall";
  if (next.waiting) return "Waiting for free memory";
  if (next.waiting_audio) return "Waiting for audio";
  return "Queued";
}

/** Use the desk's normal snapshot, including while the panel is closed. */
export function useStemWork({ stems }: Pick<Snapshot, "stems">) {
  const paused = !!stems?.paused;
  return {
    active:
      !!stems?.activity ||
      (!paused && !!stems?.decks.some((d) => d?.preparing)),
    paused,
    status: progress(stems),
    problem: stems?.decks.find((d) => d?.error)?.error ?? "",
    canPause: !!stems?.available,
    setPaused,
  };
}
