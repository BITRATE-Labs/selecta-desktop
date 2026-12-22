import { changeChoices, getChoices } from "./control-choices.ts";
import type { ControlChoices } from "./pickup-rules.ts";

type LoadMode = "classic" | "assisted" | "auto";
export type StartChoice = { mode: LoadMode; start: ControlChoices["start"] };

export function startChoice(p = getChoices()): StartChoice {
  if (p.live) return { mode: "auto", start: p.start };
  if (p.assisted) return { mode: "assisted", start: p.start };
  return { mode: "classic", start: "cue" };
}

// Switching Live load on temporarily keeps the last paused workflow.
export function chooseMode(mode: LoadMode) {
  changeChoices(
    mode === "auto"
      ? { live: true }
      : { live: false, assisted: mode === "assisted" },
  );
}
