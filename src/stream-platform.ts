import type { ComponentType } from "react";
import type { Venue } from "./visual-show";

type Panel = ComponentType<{ venue: Venue; close: () => void }>;

// A browser owns its session. The desktop can reconnect to a native stream.
export let browserStreamPanel: Panel | undefined;
export function installStreamPanel(panel: Panel) {
  browserStreamPanel = panel;
}
