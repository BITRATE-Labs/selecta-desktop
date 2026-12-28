import { send, type Audio } from "./api";

export type ClipOutput = ReturnType<typeof clipOutput>;
export type ClipRoute = { separate: boolean; output_id: number };

/** Send the exact destination advertised when Play was pressed. */
export function clipOutput({
  running,
  output_id,
  separate,
  clip_blocked,
}: Audio) {
  const route: ClipRoute | undefined =
    running && output_id != null && clip_blocked === null
      ? { separate, output_id }
      : undefined;
  const label = route
    ? separate
      ? "Preview on headphones"
      : "Preview on main output"
    : clip_blocked || "Checking preview output…";
  return { route, label };
}

// A null position is a normal finish. A short read is an error, even if the
// reader had already supplied part of the selection.
export function followClip(
  id: string,
  failed: (error: string) => void,
  progress?: (at: number | null) => void,
) {
  let active = true;
  let timer = 0;
  const read = async () => {
    try {
      const at = await send<number | null>("clip_at", { id });
      if (!active) return;
      progress?.(at);
      // Set preview needs only an end check. Clip also draws a playhead.
      if (at != null) timer = window.setTimeout(read, progress ? 32 : 250);
    } catch (e) {
      if (active) failed(String(e));
    }
  };
  void read();
  return () => {
    active = false;
    window.clearTimeout(timer);
  };
}
