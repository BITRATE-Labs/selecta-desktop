import type { Audio } from "./api";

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
