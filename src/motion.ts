import { invoke } from "@tauri-apps/api/core";
import { meterHeight, markerPosition, peakColor } from "./level-scale";
import { HitchWatch } from "./hitch-watch";
import { meterLevel, send, type Side } from "./api";
import { anchor, now, type Anchor, type Motion } from "./transport-view";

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
// Record only whether Alt coincided with a missed transport update.
function observeAlt(e: KeyboardEvent) {
  if (e.key === "Alt" && !e.repeat) hitches.alt(now());
}
window.addEventListener("keydown", observeAlt, true);
window.addEventListener("keyup", observeAlt, true);
document.addEventListener("visibilitychange", () =>
  hitches.sample(now(), 0, false),
);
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
      const gap = hitches.sample(
        ended,
        ended - started,
        active && !document.hidden,
      );
      if (gap) void send("log", { action: "ui", text: gap }).catch(() => {});
      if (trace && trace.length < 24000)
        trace.push([started, ended, packet?.at ?? -1]);
      if (
        !packet ||
        (packet.review !== undefined) !== reviewMode ||
        ended - started > 65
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
      const next = anchor(latest, packet, (started + ended) / 2);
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
          fail ? 100 * fail : active ? Math.max(3, 16 - (now() - started)) : 85,
        );
    });
}
export function followMotion(on: boolean, running: boolean, review = false) {
  if (live === on && active === running && reviewMode === review) return;
  if (on !== live || reviewMode !== review) {
    reviewMode = review;
    serial++;
    live = on;
    update(undefined);
  }
  active = running;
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
  el: HTMLElement;
  horizontal: boolean;
  level: number;
  marker: HTMLElement;
  peak: number;
  holdUntil: number;
};
const meters = new Set<Meter>();
let lastAt = 0,
  lastReading = 0,
  lastPacket: Anchor | undefined;
function paintLevels(t: number) {
  id = 0;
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
    if (marker !== m.peak) {
      m.peak = marker;
      m.marker.style.transform = markerPosition(marker, m.horizontal);
      m.marker.style.color = peakColor(marker, channel);
    }
    const level = Math.max(body, m.level - dt / (rms == null ? 580 : 390));
    if (level !== m.level) {
      m.level = level;
      const rest = (1 - level).toFixed(4);
      m.el.style.transform =
        (m.horizontal ? "scaleX(" : "scaleY(") + rest + ")";
    }
    decaying ||= level > 0 || marker > 0;
  }
  if (decaying) id = requestAnimationFrame(paintLevels);
}
listen((frame) => {
  if (frame && meters.size && !id) id = requestAnimationFrame(paintLevels);
});
export function watchMeter(
  bus: Bus,
  el: HTMLElement,
  marker: HTMLElement,
  horizontal: boolean,
) {
  const item = {
    bus,
    el,
    horizontal,
    level: -1,
    marker,
    peak: 0,
    holdUntil: 0,
  };
  meters.add(item);
  return () => {
    meters.delete(item);
  };
}
