// Words for the OBS stream. The states come from `Watch` in
// src-tauri/src/desk/obs_control.rs.
export type Stream = {
  state:
    | "idle"
    | "live"
    | "dropping"
    | "stalled"
    | "reconnecting"
    | "stopped"
    | "lost";
  seconds: number;
  kbps: number | null;
  dropped: number;
  /** Only with "lost": Selecta is trying to connect again by itself. */
  retrying?: boolean;
};
type Problem = { short: string; help?: string; bad?: boolean };
const problems: Partial<Record<Stream["state"], Problem>> = {
  dropping: {
    short: "Stream dropping frames",
    help: "Check the network, or lower the bitrate in OBS.",
  },
  stalled: {
    short: "Stream not sending",
    help: "Check the network.",
    bad: true,
  },
  reconnecting: {
    short: "Stream reconnecting",
    bad: true,
  },
  stopped: {
    short: "Stream stopped",
    help: "Start it again in OBS.",
    bad: true,
  },
  lost: {
    short: "OBS not responding",
    help: "Reconnecting.",
    bad: true,
  },
};
const unwatched: Problem = {
  short: "Stream warnings off",
  help: "Connect again in Visuals > OBS.",
  bad: true,
};
export const streamProblem = (s?: Stream | null) =>
  s?.state === "lost" && !s.retrying
    ? unwatched
    : s
      ? problems[s.state]
      : undefined;

export function streamLine({ state, seconds, kbps, dropped }: Stream) {
  if (state === "idle") return "Not streaming";
  if (state === "lost") return "";
  const two = (n: number) => String(n % 60).padStart(2, "0");
  const time = `${Math.floor(seconds / 3600)}:${two(Math.floor(seconds / 60))}:${two(seconds)}`;
  return [
    (state === "stopped" ? "Ended after " : "Live ") + time,
    kbps !== null && (kbps / 1000).toFixed(1) + " Mbit/s",
    dropped.toLocaleString() +
      (dropped === 1 ? " frame" : " frames") +
      " dropped",
  ]
    .filter(Boolean)
    .join(" · ");
}
