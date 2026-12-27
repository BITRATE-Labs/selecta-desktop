// What the controller's browse knob drives, innermost first. Back climbs one
// level and stops at the top; press descends one level. The pane level only
// exists while the library shows more than one view.
export type Level = "tracks" | "playlists" | "sources" | "panes";

export function back(level: Level, panes: number, sources = false): Level {
  if (level === "tracks") return "playlists";
  if (level === "playlists" && sources) return "sources";
  return panes > 1 ? "panes" : level;
}

export function press(level: Level, sources = false): Level {
  if (level === "panes" && sources) return "sources";
  return level === "panes" || level === "sources" ? "playlists" : "tracks";
}

export function fit(level: Level, panes: number, sources = false): Level {
  if (level === "panes" && panes < 2) return press(level, sources);
  return level === "sources" && !sources ? "playlists" : level;
}

// Turning moves between views or sources without wrapping.
export const turn = (active: number, by: number, count: number) =>
  Math.max(0, Math.min(count - 1, active + by));
