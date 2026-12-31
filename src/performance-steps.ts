import { localStorage } from "./window-storage.ts";

const key = "selecta-performance-setup-v1";
export function setupSeen() {
  try {
    return !!localStorage.getItem(key);
  } catch {
    return true;
  }
}
export function sawSetup() {
  try {
    localStorage.setItem(key, "done");
  } catch {
    /* preferences unavailable */
  }
}

/** What is known of this computer. Undefined: not read yet. */
export type Facts = {
  /** The scene on Program, or empty. */
  scene?: string;
  /** The saved stream, or empty. */
  stream?: string;
  live?: boolean;
  /** The state of OBS in words, or empty without one. */
  obs?: string;
  inObs?: boolean;
  spout?: boolean;
  /** A browser has no OBS and no Spout. */
  browser?: boolean;
};
export type StepId = "visuals" | "stream" | "outputs";
export type Step = { id: StepId; value: string; done: boolean };

/** In the order they build on each other. */
export function setupSteps(f: Facts): Step[] {
  const step = (id: StepId, done: string | undefined, other?: string) => ({
    id,
    done: !!done,
    value: done || other || "Not set up",
  });
  const outputs = [f.inObs && "In OBS", f.spout && "Spout on"]
    .filter(Boolean)
    .join(" · ");
  return [
    step("visuals", f.scene),
    step("stream", f.stream && f.stream + (f.live ? " · Live" : "")),
    ...(f.browser ? [] : [step("outputs", outputs, f.obs)]),
  ];
}
/** The one to do now. */
export const nextStep = (steps: Step[]) => steps.find((s) => !s.done)?.id;
