// What the controller's browse knob drives, innermost first. Back climbs one
// level and stops at the top; press descends one level. The pane level only
// exists while the library shows more than one view.
export type Level = "tracks" | "playlists" | "panes";

export const back = (level: Level, panes: number): Level =>
  level === "tracks"
    ? "playlists"
    : level === "playlists" && panes > 1
      ? "panes"
      : level;

export const press = (level: Level): Level =>
  level === "panes" ? "playlists" : "tracks";

export const fit = (level: Level, panes: number): Level =>
  level === "panes" && panes < 2 ? "playlists" : level;

// Turning at the pane level moves between views without wrapping.
export const turn = (active: number, by: number, panes: number) =>
  Math.max(0, Math.min(panes - 1, active + by));
