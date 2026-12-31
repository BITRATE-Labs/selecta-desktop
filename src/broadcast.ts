import { useSyncExternalStore } from "react";
import { send } from "./api";
import { askBeforeStreaming, keepProgram } from "./performance-stream";
import {
  outputName,
  outputsOf,
  streamName,
  type Output,
} from "./stream-services";
import type { Venue } from "./visual-show";

export type Profile = {
  id: number;
  name: string;
  kbps: number;
  fps?: number;
  venue: Venue;
  outputs?: Output[];
};
export type Transport = {
  state: "starting" | "live" | "reconnecting" | "failed" | "stopped";
  error: string | null;
  kbps: number;
  audio_kbps: number;
  live_ms: number;
  video_dropped: number;
  audio_dropped: number;
  silence: number;
  retries: number;
  retry_ms: number;
  queue_ms: number;
};
export type Report = {
  profile: Profile;
  transport: Transport;
  /** One for each of the profile's outputs once they connect. */
  outputs?: Transport[];
  skipped: number;
  missed: number;
  age: number;
};

export const broadcast = <T>(
  action: string,
  fields?: Record<string, unknown>,
) => send<T>("broadcast", { action, ...fields });

export async function startStage() {
  await send("stage", { enable: true });
  window.dispatchEvent(new Event("stage-change"));
}

// A profile is never armed by loading the workspace. Reattach to an existing
// session once after a WebView reload. Poll only while it may be on air.
type Live = { report?: Report; uncertain?: boolean; busy?: boolean };
let live: Live = {};
let checked = false;
let generation = 0;
let timer = 0;
const watchers = new Set<() => void>();
function change(next: Live) {
  checked = true;
  live = next;
  if (next.report?.transport.state === "failed") askBeforeStreaming();
  watchers.forEach((notify) => notify());
}
export function onAir() {
  const state = live.report?.transport.state;
  return Boolean(
    live.busy ||
    live.uncertain ||
    (state && state !== "failed" && state !== "stopped"),
  );
}
function schedule() {
  clearTimeout(timer);
  if (onAir() && watchers.size && !live.busy)
    timer = window.setTimeout(read, 1000);
}
async function read() {
  const now = ++generation;
  try {
    const report = await broadcast<Report | null>("status");
    if (now === generation) change(report ? { report } : {});
  } catch {
    // A reloading window may not yet know about a running native stream.
    if (now === generation) change({ ...live, uncertain: true });
  }
  if (now === generation) schedule();
}
function watch(notify: () => void) {
  watchers.add(notify);
  if (
    watchers.size === 1 &&
    !live.busy &&
    (onAir() || "__TAURI_INTERNALS__" in window)
  )
    void read();
  return () => {
    watchers.delete(notify);
    if (!watchers.size) clearTimeout(timer);
  };
}
export const useBroadcast = () => useSyncExternalStore(watch, () => live);
// A direct-only output has no Spout sender. Its native preview buffer is
// still available, including on reattachment after the window reloads.
export const useBroadcastVenue = () =>
  useSyncExternalStore(watch, () => {
    const report = live.report;
    return report &&
      report.transport.state !== "stopped" &&
      report.transport.state !== "failed"
      ? report.profile.venue
      : undefined;
  });
// A window can reload while a stream keeps going. Wait for that one native
// answer before deciding whether it is safe to interrupt the DJ.
export const useBroadcastActive = () =>
  useSyncExternalStore(watch, () =>
    !checked && "__TAURI_INTERNALS__" in window ? undefined : onAir(),
  );
// One destination can drop out while the others stay live. The title bar has
// room for one, so it names that one.
function troubled({ transport, outputs }: Report) {
  return transport.state === "live"
    ? outputs?.findIndex((o) => o.state !== "live")
    : undefined;
}
// Keep the full switcher and decks out of the once-per-second redraw.
export const useBroadcastState = () =>
  useSyncExternalStore(watch, () => {
    const { uncertain, report, busy } = live;
    if (uncertain) return "unknown";
    if (!report) return busy ? "starting" : undefined;
    const { state } = report.outputs?.[troubled(report) ?? -1] ?? {};
    return state ?? report.transport.state;
  });
export const useBroadcastName = () =>
  useSyncExternalStore(watch, () => {
    const { report } = live;
    if (!report?.profile) return;
    const output = outputsOf(report.profile)[troubled(report) ?? -1];
    return output
      ? outputName(output, report.profile)
      : streamName(report.profile);
  });
export async function transmit(
  id?: number,
  automatic = false,
  revision?: number,
) {
  if (live.busy) return;
  const done = keepProgram();
  // Only Stop acts on an existing session. A new start cannot inherit a
  // terminal report or its profile, even if its own reply is lost.
  const before = id === undefined ? live : {};
  generation++;
  clearTimeout(timer);
  change({ ...before, busy: true });
  try {
    if (id === undefined) {
      await broadcast("stop");
      change({});
    } else {
      await startStage();
      const report = await broadcast<Report>("start", {
        id,
        confirm: true,
        ...(automatic ? { automatic: true } : {}),
        ...(revision === undefined ? {} : { revision }),
      });
      change({ report });
    }
  } catch (error) {
    // Keep Stop reachable until we know whether the native side acted.
    change({ ...before, uncertain: true });
    void read();
    throw error;
  } finally {
    done();
    schedule();
  }
}
