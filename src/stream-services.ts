import { destinationName } from "./destinations";
import { defaultStreamFps } from "./stage-delivery";
import table from "./stream-services.json" with { type: "json" };
import type { Profile } from "./broadcast";

/** One table for the window and the desk (src-tauri/src/broadcast/service.rs):
 * address, bitrate and keyframes of each service. `start` is the address to
 * begin with where every channel has its own. */
export type Service = keyof typeof table;
export const services: Record<
  Service,
  {
    name: string;
    server?: string;
    start?: string;
    kbps: number;
    keyframeMs: number;
  }
> = table;
export type Output = { service: Service; server?: string };

export const outputsOf = (profile: Profile): Output[] =>
  profile.outputs ?? [{ service: "vrcdn" }];
/** A custom server has no name of its own, so its profile lends one. */
export const outputName = (output: Output, profile: Profile) =>
  output.service === "custom" ? profile.name : services[output.service].name;
export const streamName = (profile: Profile) =>
  [...new Set(outputsOf(profile).map((o) => outputName(o, profile)))].join(
    " + ",
  );
export const transportOf = ({ service, server }: Output) =>
  (server ?? services[service].server)?.startsWith("rtmp:")
    ? "RTMP, unencrypted"
    : "RTMPS";

/** One encoder feeds them all, so the most modest service decides. */
export const defaultRate = (outputs: Output[]) =>
  Math.min(...outputs.map((o) => services[o.service].kbps));
export const quality = (kbps: number) =>
  (kbps === 5000 ? "1080p" : "720p") + " · " + kbps + " kbps";
export const programLine = ({ venue, kbps, fps }: Profile) =>
  [
    destinationName[venue],
    quality(kbps),
    (fps ?? defaultStreamFps) + " fps",
  ].join(" · ");
