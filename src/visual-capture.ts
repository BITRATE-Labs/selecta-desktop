import type { ComponentType } from "react";
import type { Venue, VisualScene } from "./visual-show";

export const captureKinds = ["webcam", "window"] as const;
export type CaptureKind = (typeof captureKinds)[number];

export function hasCapture(scene: VisualScene, kind?: CaptureKind) {
  return scene.zones.some((zone) =>
    kind
      ? zone.content === kind
      : zone.content === "webcam" || zone.content === "window",
  );
}

type CaptureControls = {
  Panel: ComponentType<{ draft: VisualScene }>;
  Stop: ComponentType;
  watch: (listener: () => void) => () => void;
  revision: () => number;
  preview: (draft?: VisualScene) => void;
  ready: (scene: VisualScene) => boolean;
  live: (scene: VisualScene, venue: Venue, revision?: number) => boolean;
  authorize: (event: Event, venue: Venue, scene: VisualScene) => object;
};

let controls: CaptureControls | undefined;
export const browserCapture = () => controls;
export function installVisualCapture(host: CaptureControls) {
  controls = host;
  return () => {
    if (controls === host) controls = undefined;
  };
}
