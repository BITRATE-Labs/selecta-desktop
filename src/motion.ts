import { invoke } from "@tauri-apps/api/core";
import { slowReads } from "./activity";
import { meterHeight } from "./level-scale";
import { HitchWatch, LateFrames } from "./hitch-watch";
import { meterLevel, send, type Side } from "./api";
import {
  anchor,
  now,
  reachAfter,
  readingTime,
  type Anchor,
  type Motion,
} from "./transport-view";

// A single pending cursor read is enough, even when the window is busy.
// This read never waits behind a folder scan or a full room snapshot.
type Listener = (frame: Anchor | undefined) => void;
const listeners = new Set<Listener>();
let latest: Anchor | undefined;
let poll = 0,
  id = 0,
  live = false,
  reviewMode = false,
  active = false,
  // The desk's answer to a press. The sound follows within moments.
  expected = false,
  reading = false;
let serial = 0;
let trace: number[][] | undefined;
let renders: number[] | undefined;
export function painted() {
  if (renders && renders.length < 24000) renders.push(now());
}
export function measurePaints(on: boolean) {
  const values = renders ?? [];
  renders = on ? [] : undefined;
  return values;
}
const hitches = new HitchWatch();
// The desk's own time for the last reply. The page's timer also counts the wait
// for this thread. Cleared each time, because the browser stops at 250 entries.
function answerTime(started: number) {
  const entry = performance
    .getEntriesByType("resource")
    .findLast((e) => e.name.endsWith("/transport_view"));
  performance.clearResourceTimings();
  // An entry can arrive after its reply was read. Never take it for the next.
  if (entry && performance.timeOrigin + entry.startTime >= started - 1)
    return entry.duration;
}
type LongFrame = PerformanceEntry & { scripts: PerformanceEntry[] };
const slowFrames = PerformanceObserver.supportedEntryTypes.includes(
  "long-animation-frame",
)
  ? new PerformanceObserver((list) => noteFrames(list.getEntries()))
  : undefined;
let longest: { all: number; script: number } | undefined;
function noteFrames(entries: PerformanceEntry[]) {
  for (const e of entries as LongFrame[])
    if (e.duration > (longest?.all ?? 0))
      longest = {
        all: e.duration,
        script: e.scripts.reduce((sum, s) => sum + s.duration, 0),
      };
}
slowFrames?.observe({ type: "long-animation-frame" });
function slowFrame() {
  noteFrames(slowFrames?.takeRecords() ?? []);
  const frame = longest;
  longest = undefined;
  return frame;
}
let graphics = false;
/** Once, and only after a gap: asking for a context takes a moment. */
function graphicsName() {
  if (graphics) return "";
  graphics = true;
  const gl = document.createElement("canvas").getContext("webgl");
  const info = gl?.getExtension("WEBGL_debug_renderer_info");
  const name = info && gl?.getParameter(info.UNMASKED_RENDERER_WEBGL);
  gl?.getExtension("WEBGL_lose_context")?.loseContext();
  return `, window ${innerWidth} x ${innerHeight} at ${devicePixelRatio}, graphics ${name || "none"}`;
}
// Record only whether Alt coincided with a missed transport update.
function observeAlt(e: KeyboardEvent) {
  if (e.key === "Alt" && !e.repeat) hitches.alt(now());
}
window.addEventListener("keydown", observeAlt, true);
window.addEventListener("keyup", observeAlt, true);
document.addEventListener("visibilitychange", () =>
  hitches.sample(now(), 0, false),
);
const loads = new Set<(load: Motion["load"]) => void>();
export function watchLoad(show: (load: Motion["load"]) => void) {
  loads.add(show);
  return () => {
    loads.delete(show);
  };
}
let fail = 0;
export function listen(listener: Listener) {
  listeners.add(listener);
  listener(latest);
  return () => {
    listeners.delete(listener);
  };
}
export function current() {
  return latest;
}
export function measureMotion(on: boolean) {
  const values = trace ?? [];
  trace = on ? [] : undefined;
  return values;
}
function update(packet: Anchor | undefined) {
  latest = packet;
  for (const fn of listeners) fn(packet);
}
function pollFrame() {
  poll = 0;
  if (!live || reading) return;
  const started = now(),
    generation = serial;
  reading = true;
  void invoke<Motion | null>("transport_view")
    .then((packet) => {
      if (!live || serial !== generation) return;
      const ended = now();
      const answer = answerTime(started);
      const read = readingTime(started, ended, answer);
      // Before a late reply is dropped: a struggling PC is what it shows.
      if (packet) for (const show of loads) show(packet.load);
      const gap = hitches.sample(
        ended,
        ended - started,
        active && !document.hidden,
        {
          empty: !packet,
          dropped: read === undefined,
          answer,
          frame: slowFrame(),
        },
      );
      if (gap)
        void send("log", { action: "ui", text: gap + graphicsName() }).catch(
          () => {},
        );
      if (trace && trace.length < 24000)
        trace.push([started, ended, packet?.at ?? -1]);
      if (
        !packet ||
        read === undefined ||
        (packet.review !== undefined) !== reviewMode
      )
        return;
      fail = 0;
      // Repeated frame numbers must not restart a stopped device clock.
      if (
        packet.at === latest?.at &&
        packet.review === latest.review &&
        packet.seeks === latest.seeks &&
        ended - latest.when > 180
      )
        return;
      const next = anchor(
        latest,
        packet,
        read,
        reachAfter(latest, ended - read),
      );
      active = packet.review ?? packet.decks.some((d) => !!d.speed);
      update(next);
    })
    .catch(() => {
      fail = Math.min(4, fail + 1);
    })
    .finally(() => {
      reading = false;
      if (live && !poll)
        poll = window.setTimeout(
          pollFrame,
          fail
            ? 100 * fail
            : active || expected
              ? Math.max(3, (active ? 16 : 8) - (now() - started))
              : slowReads()
                ? 500
                : 85,
        );
    });
}
export function followMotion(on: boolean, running: boolean, review = false) {
  if (live === on && expected === running && reviewMode === review) return;
  if (on !== live || reviewMode !== review) {
    reviewMode = review;
    serial++;
    live = on;
    update(undefined);
  }
  active = expected = running;
  window.clearTimeout(poll);
  poll = 0;
  if (on) pollFrame();
}
export function wakeMotion() {
  if (!live || reading) return;
  window.clearTimeout(poll);
  poll = window.setTimeout(pollFrame, 0);
}

export type Bus = Side | "master" | "phones";
type Meter = {
  bus: Bus;
  paint: (level: number, peak: number) => void;
  level: number;
  peak: number;
  holdUntil: number;
};
const meters = new Set<Meter>();
const lateFrames = new LateFrames();
let drawing = false;
document.addEventListener("visibilitychange", () => (drawing = false));
let lastAt = 0,
  lastReading = 0,
  lastPacket: Anchor | undefined;
function paintLevels(t: number) {
  id = 0;
  // The meters draw every frame while music plays, so they can tell whether
  // the window keeps up. No drawing is added to find out.
  const slow = lateFrames.frame(t, drawing);
  if (slow) void send("log", { action: "frames", ...slow }).catch(() => {});
  drawing = false;
  const dt = Math.min(100, Math.max(0, t - lastAt));
  lastAt = t;
  const fresh = latest !== lastPacket;
  lastPacket = latest;
  if (!latest) return;
  if (fresh) lastReading = t;
  let decaying = false;
  for (const m of meters) {
    // The engine already smooths channel energy on its sample clock. A
    // 144 Hz display paints several times per reading. Do not feed zeros
    // between readings, but do let a disconnected or stalled meter fall.
    if (typeof m.bus === "number" && !fresh && t - lastReading < 40) {
      decaying ||= m.level > 0 || m.peak > 0;
      continue;
    }
    const v = !fresh
      ? 0
      : typeof m.bus === "number"
        ? meterLevel(latest.levels, m.bus)
        : latest.levels[m.bus];
    const channel = typeof m.bus === "number";
    const rms =
      fresh && typeof m.bus === "number"
        ? latest.levels.pre_rms?.[m.bus]
        : undefined;
    const peak = meterHeight(v, channel);
    const body = rms == null ? peak : meterHeight(rms, channel);
    // Hold the isolated peak briefly. No level stays pegged after a stall.
    const marker =
      peak >= m.peak
        ? peak
        : Math.max(
            peak,
            m.peak - Math.min(dt, Math.max(0, t - m.holdUntil)) / 650,
          );
    if (peak > 0 && peak >= m.peak) m.holdUntil = t + 145;
    const level = Math.max(body, m.level - dt / (rms == null ? 580 : 390));
    if (marker !== m.peak || level !== m.level) {
      m.peak = marker;
      m.level = level;
      m.paint(level, marker);
    }
    decaying ||= level > 0 || marker > 0;
  }
  if (decaying) {
    drawing = true;
    id = requestAnimationFrame(paintLevels);
  }
}
listen((frame) => {
  if (frame && meters.size && !id) id = requestAnimationFrame(paintLevels);
});
export function watchMeter(
  bus: Bus,
  paint: (level: number, peak: number) => void,
) {
  const item = { bus, paint, level: 0, peak: 0, holdUntil: 0 };
  paint(0, 0);
  meters.add(item);
  return () => {
    meters.delete(item);
  };
}
