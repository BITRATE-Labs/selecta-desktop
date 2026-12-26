/// <reference types="vite/client" />
import { accountIdentity, subscribeAccount } from "./account";
import {
  accountKey,
  cleanLabel,
  project,
  reporter,
  type Capture,
  type Surface,
} from "./analytics-core";
import { observeJoins } from "./analytics-join";
import { nearMiss, type Point } from "./control-stats";
import type { Snapshot } from "./api";
import { version } from "../package.json";

const destination = project(
  import.meta.env.VITE_SELECTA_POSTHOG_REGION,
  import.meta.env.VITE_SELECTA_POSTHOG_TOKEN,
);
const windows = "__TAURI_INTERNALS__" in globalThis;
export const analyticsConfigured =
  !!destination &&
  import.meta.env.PROD &&
  (windows || location.origin === "https://selecta.basicbit.net");
const key = "selecta.usage.v1";
const listeners = new Set<() => void>();
let ui = { ready: false, name: "" };
export const summary = () => ui;
export function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
type Choice = { enabled: boolean; named: boolean };
const off = { enabled: false, named: false };
let consent: Choice = off;
export const choice = () => consent;
export const reportingId = () =>
  consent.enabled ? (guest ? "guest:" + guest : "account:" + scope) : "";
let metrics: ReturnType<typeof reporter> | undefined;
let surface: Surface;
let layout = "",
  lastPlay = -Infinity,
  attempt = 0;
let scope = "",
  guest = "",
  pending: AbortController | undefined;
let stopControls: (() => void) | undefined;
type Native = (action: string, row?: Capture) => Promise<boolean>;
let native: Native | undefined;
function id() {
  const account = accountIdentity();
  return account ? accountKey(account.analyticsId) : "guest";
}
function name() {
  return cleanLabel(
    accountIdentity()?.name ?? localStorage.getItem("selecta-room-name") ?? "",
  );
}
function update() {
  let label = "";
  try {
    label = name();
  } catch {
    /* storage blocked */
  }
  if (metrics && consent.named && ui.name !== label) metrics.label(label);
  ui = { ready: true, name: label };
  listeners.forEach((f) => f());
}
function reset() {
  pending?.abort();
  pending = undefined;
  stopControls?.();
  stopControls = undefined;
  if (metrics && native) void native("stop");
  metrics?.stop();
  metrics = undefined;
  observeJoins();
  attempt = 0;
  consent = off;
  lastPlay = -Infinity;
  guest = "";
}
function deliver(row: Capture) {
  if (!destination || !pending || !consent.enabled || scope !== id()) return;
  try {
    if (native) {
      void native("event", row);
      return;
    }
    void fetch("https://" + destination.host + "/i/v0/e/", {
      method: "POST",
      credentials: "omit",
      referrerPolicy: "no-referrer",
      redirect: "error",
      headers: { "Content-Type": "application/json" },
      keepalive: true,
      signal: pending.signal,
      body: JSON.stringify({ ...row, api_key: destination.token }),
    }).catch(() => {});
  } catch {
    /* Never interrupt playback for analytics. */
  }
}
function sync(late: boolean) {
  reset();
  scope = id() ?? "";
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? "null");
    if (
      scope &&
      saved?.scope === scope &&
      saved.enabled === true &&
      (scope !== "guest" || accountKey(saved.guest))
    ) {
      guest = scope === "guest" ? saved.guest : "";
      consent = { enabled: true, named: saved.named === true };
      pending = new AbortController();
      if (native) void native("start");
      metrics = reporter(
        windows ? "windows" : "web",
        surface,
        version,
        deliver,
      );
      metrics.start(guest || scope, !guest, late);
      if (surface === "desk") {
        observeJoins(metrics);
        stopControls = controls(metrics);
      }
      if (consent.named && name() === ui.name && ui.name)
        metrics.label(ui.name);
    }
  } catch {
    reset();
  }
  update();
}
export function configure(next: Choice) {
  if (!ui.ready || !scope || scope !== id()) return false;
  try {
    if (!next.enabled) localStorage.removeItem(key);
    else
      localStorage.setItem(
        key,
        JSON.stringify({
          ...next,
          scope,
          guest: scope === "guest" ? guest || crypto.randomUUID() : "",
        }),
      );
    if (next.enabled && consent.enabled) {
      consent = next;
      metrics?.label(next.named ? name() : "");
      update();
    } else sync(true);
    return true;
  } catch {
    reset();
    update();
    return false;
  }
}
let active = false;
export function activate(page: Surface) {
  if (!analyticsConfigured || active) return;
  active = true;
  surface = page;
  let closed = false;
  function storage(e: StorageEvent) {
    if (e.key === key || e.key === null) sync(true);
    else if (e.key === "selecta-room-name") update();
  }
  const unsubscribe = subscribeAccount(() => {
    if (!ui.ready) return;
    if (id() !== scope) {
      try {
        localStorage.removeItem(key);
      } catch {
        /* storage blocked */
      }
      sync(true);
    } else update();
  });
  async function boot() {
    if (windows) {
      const { invoke } = await import("@tauri-apps/api/core");
      if (closed) return;
      // Serialize IPC so stop cannot be overtaken by an earlier start.
      let tail = Promise.resolve(false);
      native = (action, row) => {
        const epoch = pending;
        tail = tail.then(() => {
          if (epoch?.signal.aborted) return false;
          return invoke<boolean>("request", {
            req: { cmd: "selecta_analytics", action, row },
          }).catch(() => false);
        });
        return tail;
      };
      if (!(await native("available")) || closed) return;
    }
    if (closed) return;
    window.addEventListener("storage", storage);
    window.addEventListener("selecta-profile", update);
    sync(false);
  }
  void boot().catch(() => {});
  return () => {
    closed = true;
    active = false;
    unsubscribe();
    window.removeEventListener("storage", storage);
    window.removeEventListener("selecta-profile", update);
    metrics?.flush(performance.now());
    reset();
    ui = { ready: false, name: "" };
  };
}
function controls(a: ReturnType<typeof reporter>) {
  let last: Element | undefined,
    at = 0,
    miss: Point | undefined;
  const down = (e: PointerEvent) => {
    if (
      !e.isTrusted ||
      !e.isPrimary ||
      e.button !== 0 ||
      !(e.target instanceof Element)
    )
      return;
    const now = performance.now(),
      prior = miss;
    miss = undefined;
    if (
      !e.target.closest("dialog,[popover],input,textarea,[contenteditable]")
    ) {
      const target =
        e.target.closest<HTMLElement>("[data-point]")?.dataset.point;
      if (target) a.region(target);
    }
    const b = e.target.closest("button");
    if (!b || b.disabled) {
      last = undefined;
      if (
        !e.target.closest(
          "button,input,textarea,select,[contenteditable],dialog,[role=button]",
        )
      )
        miss = { x: e.clientX, y: e.clientY, at: now };
      return;
    }
    const control = b.matches(".playRing.play")
      ? "play"
      : b.matches(".playRing.hold")
        ? "cue"
        : b.matches(".smartSnapButton")
          ? "snap"
          : b.matches(".alignButton")
            ? "align"
            : "";
    if (!control) {
      last = undefined;
      return;
    }
    if (control === "play") lastPlay = now;
    const box = b.getBoundingClientRect();
    const round =
      b.matches(".playRing") && b.closest('[data-transport="traditional"]');
    a.press(
      control,
      e.pointerType,
      box.width * box.height * (round ? Math.PI / 4 : 1),
      b === last && now - at <= 350,
      nearMiss(prior, box, now),
    );
    last = b;
    at = now;
  };
  const visible = () =>
    a.layout(document.hidden ? "" : layout, performance.now());
  const timer = window.setInterval(() => a.flush(performance.now()), 300000);
  window.addEventListener("pointerdown", down, true);
  document.addEventListener("visibilitychange", visible);
  visible();
  return () => {
    clearInterval(timer);
    window.removeEventListener("pointerdown", down, true);
    document.removeEventListener("visibilitychange", visible);
  };
}
export function desk(s: Snapshot, next: string) {
  if (layout !== next) {
    layout = next;
    metrics?.layout(document.hidden ? "" : layout, performance.now());
  }
  if (!metrics || s.review) return;
  const room = s.room;
  metrics.fault("output_lost", !!s.audio.continuing);
  metrics.fault("room_load", !!room?.group?.decks.some((d) => d?.failed));
  const interruption = room?.group?.interruption?.kind;
  for (const kind of ["link", "clock_paused", "output_behind", "control_order"])
    metrics.fault(kind, interruption === kind);
  if (room?.group && !room.online) return;
  let ready = false,
    playing = false;
  for (const [i, d] of s.view.board.decks.entries()) {
    if (!d.length || s.checking?.[i] || d.holding || s.audition === i) continue;
    if (room?.group && room.group.decks[i]?.source !== room.role) continue;
    ready = true;
    playing ||= d.playing;
  }
  metrics.local(ready, playing, performance.now() - lastPlay < 1200);
  if (
    room?.online &&
    room.group &&
    s.audio.running &&
    !s.audio.continuing &&
    s.audio.local.speakers > 0 &&
    s.view.levels.master > 0.0001
  )
    metrics.audio();
}
export function listen(
  status: {
    kind: string;
    peak?: number;
    view?: { phase: string };
    stop?: string;
  } | null,
  audible: boolean,
) {
  if (!metrics || !status) {
    attempt = 0;
    return;
  }
  if (!attempt) attempt = metrics.join();
  if (status.kind === "listening" && status.view?.phase === "live") {
    metrics.success(attempt);
    if (audible && (status.peak ?? 0) > 0.0001) metrics.audio();
  } else if (status.kind === "stopped") {
    metrics.failed(attempt, status.stop);
  }
}
export function download(portable: boolean) {
  metrics?.download(portable);
}
