import type { Listen, Review } from "./api";
import type { SetDraft } from "./set-history";

export function masterFallback(meta: Review) {
  if (!meta.master && !meta.streamed) return;
  if (meta.missing_parts) return "WAV only. Some Studio stems are missing.";
  if (!meta.streamed || meta.missing_sources)
    return "WAV only. Re-import the original tracks to mix again.";
}

export function replayTransport(r: Listen, range: SetDraft, running: boolean) {
  const action = r.playing ? "Pause" : "Listen";
  const problem = r.playback_issue || (!running && "Audio output unavailable");
  if (problem) return { action, notice: problem, error: true };
  if (r.buffering) return { action, notice: "Buffering…" };
  if (!r.playing && range.frames > 0) {
    const trimmed = range.start !== 0 || range.end !== range.frames;
    if (trimmed && r.cursor === range.end)
      return { action: "Restart", notice: "End of set" };
    if (r.cursor >= range.frames)
      return { action: "Restart", notice: "End of recording" };
  }
  return { action };
}

function plainSpace(e: KeyboardEvent) {
  return (
    (e.key === " " || e.code === "Space") &&
    !e.defaultPrevented &&
    !e.isComposing &&
    !e.ctrlKey &&
    !e.metaKey &&
    !e.altKey &&
    !e.shiftKey
  );
}

// Replay owns Space on the desk and timeline. Other controls keep their
// native keyboard behavior, including buttons, editors and open menus.
export function replaySpace(
  e: KeyboardEvent,
  listen: HTMLButtonElement,
  slider: HTMLInputElement,
) {
  if (
    !plainSpace(e) ||
    listen.disabled ||
    (e.target !== document.body &&
      e.target !== slider &&
      e.target !== listen) ||
    document.querySelector("dialog[open],.menuList,.tempoMenu,:popover-open")
  )
    return;
  e.preventDefault();
  if (!e.repeat) listen.click();
}
