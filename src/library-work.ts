import { send, type Snapshot } from "./api";

async function setPaused(paused: boolean) {
  await send("analysis", { action: "pause_work", paused });
  window.dispatchEvent(new Event("desk-changed"));
}

type LibraryWork = Pick<
  Snapshot,
  "library_paused" | "library_scanning" | "grids" | "importing"
>;

function progress(s: LibraryWork) {
  const { grids, library_paused, library_scanning } = s;
  if (library_paused) {
    if (grids?.now && !grids.paused) return "Finishing current track";
    if (library_scanning) return "Pausing…";
    if (s.importing.active) return "Paused · Import continues";
    return "Paused";
  }
  if (grids && !grids.paused)
    return `Analyzing tracks · ${grids.done}/${grids.total}`;
  if (library_scanning === "matches") return "Matching recordings";
  if (library_scanning) return "Scanning music folders";
  if (!grids) return "Idle";
  return s.importing.active ? "Waiting for import" : "Waiting for resources";
}

/** Explicit imports and deck loads stay available during a library pause. */
export function useLibraryWork(s: LibraryWork) {
  const paused = !!s.library_paused;
  return {
    active:
      !!s.library_scanning ||
      !!(s.grids && !s.grids.paused && (!paused || s.grids.now)),
    paused,
    status: progress(s),
    problem: "",
    canPause: typeof s.library_paused === "boolean",
    setPaused,
  };
}
