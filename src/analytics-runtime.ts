/// <reference types="vite/client" />
import { listenStorage, localStorage } from "./window-storage.ts";
import { accountIdentity, subscribeAccount } from "./account";
import {
  accountKey,
  cleanLabel,
  project,
  reporter,
  type Capture,
  type Surface,
  type UsageKey,
  type UsageSettings,
} from "./analytics-core";
import { observeJoins } from "./analytics-join";
import { nearMiss, type Point } from "./control-stats";
import type { Snapshot } from "./api";
import type { LibraryReport } from "./library-report.ts";
import type { CueReport } from "./cue-report.ts";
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
// Resolve the one-time usage choice before opening another launch dialog.
// A disabled build or a web page never waits for the native profile check.
let checking = analyticsConfigured && windows;
export const usagePending = () => checking;
const key = "selecta.usage.v1";
const listeners = new Set<() => void>();
let ui = { ready: false, name: "", unseen: false, desk: false };
export const summary = () => ui;
export function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
type Choice = {
  enabled: boolean;
  named: boolean;
  settings: boolean;
  cues?: boolean;
};
// The desktop shares unless the DJ turns it off, with the DJ name. Nothing is
// sent while `unseen`: the switch has not been shown here yet. The website
// shares only after a visitor turns it on.
export const onByDefault = windows;
const off = { enabled: false, named: false, settings: false };
let consent: Choice = off;
export const choice = () => consent;
export const reportingId = () =>
  consent.enabled
    ? scope === "guest"
      ? "guest:" + guest
      : "account:" + scope
    : "";
let metrics: ReturnType<typeof reporter> | undefined;
let surface: Surface;
let settingsSource: UsageSettings | undefined;
// Kept until the visit ends, even after revocation. Turning the switch back
// on must not send a second snapshot in the same visit.
let settingsReport: AbortController | undefined;
let cueReports: AbortController | undefined;

// A scan can outlive a visit. Never attach the result to a later account.
export function libraryReporter() {
  const permission = pending,
    active = metrics;
  if (!permission || !active || !consent.enabled || surface !== "desk") return;
  return (value: LibraryReport) => {
    if (
      permission !== pending ||
      permission.signal.aborted ||
      active !== metrics ||
      !consent.enabled
    )
      return;
    try {
      active.library(value);
    } catch {
      /* Reporting is independent of library checks. */
    }
  };
}

// Capture consent at the start of a save. Ignore the result if the user
// changes account, session or permission while the write is in flight.
export function cueReporter() {
  const permission = cueReports;
  if (!permission || !metrics) return;
  return (build: () => CueReport | undefined) => {
    if (permission !== cueReports || permission.signal.aborted) return;
    try {
      const value = build();
      if (value) metrics?.correction(value);
    } catch {
      // The edit is already saved. A failed report cannot affect it.
    }
  };
}
let layout = "",
  lastPlay = -Infinity,
  attempt = 0;
let scope = "",
  guest = "",
  unseen = false,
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
  ui = { ready: true, name: label, unseen, desk: !!settingsSource };
  listeners.forEach((f) => f());
}
function reset() {
  pending?.abort();
  pending = undefined;
  settingsReport?.abort();
  settingsReport = undefined;
  cueReports?.abort();
  cueReports = undefined;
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
  unseen = false;
}
function shareSettings() {
  if (!metrics || !settingsSource || !consent.settings || settingsReport)
    return;
  settingsReport = new AbortController();
  try {
    if (native) void native("settings");
    metrics.settings(settingsSource);
  } catch {
    // A damaged preference must not interfere with the desk.
  }
}
function delivery(row?: Capture) {
  if (row?.event === "cue_edit") return cueReports;
  return row?.event === "settings_changed" ? settingsReport : pending;
}
function deliver(row: Capture) {
  const request = delivery(row);
  if (
    !destination ||
    !request ||
    request.signal.aborted ||
    !consent.enabled ||
    scope !== id()
  )
    return;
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
      signal: request.signal,
      body: JSON.stringify({ ...row, api_key: destination.token }),
    }).catch(() => {});
  } catch {
    /* Never interrupt playback for analytics. */
  }
}

type SavedChoice = Choice & { scope: string; guest: string };

function currentChoice(
  profile: string,
  prompt: boolean,
  saved: SavedChoice | null,
): Choice {
  const enabled =
    !!profile &&
    !prompt &&
    (windows || saved?.scope === profile) &&
    saved?.enabled === true &&
    (profile !== "guest" || !!accountKey(saved.guest));
  return {
    enabled,
    named: enabled && saved.named === true,
    settings: enabled && saved.scope === profile && saved.settings === true,
    cues: enabled && saved.scope === profile && saved.cues === true,
  };
}

function shareCues() {
  if (!!cueReports === (consent.cues === true && surface === "desk")) return;
  cueReports?.abort();
  cueReports = consent.cues ? new AbortController() : undefined;
  if (native) void native("cues");
}

function changeConsent(active: ReturnType<typeof reporter>, next: Choice) {
  const prior = consent;
  consent = next;
  if (prior.named !== next.named) active.label(next.named ? name() : "");
  if (prior.settings && !next.settings) {
    settingsReport?.abort();
    if (native) void native("settings");
  }
  shareSettings();
  shareCues();
}

function startReporting(next: Choice, savedGuest: string, late: boolean) {
  guest = savedGuest;
  consent = next;
  pending = new AbortController();
  if (native) void native("start");
  metrics = reporter(windows ? "windows" : "web", surface, version, deliver);
  metrics.start(scope === "guest" ? guest : scope, scope !== "guest", late);
  if (surface === "desk") {
    observeJoins(metrics);
    stopControls = controls(metrics);
    shareSettings();
    shareCues();
  }
  if (consent.named && name() === ui.name && ui.name) metrics.label(ui.name);
}

function sync(late: boolean) {
  const profile = id() ?? "";
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? "null");
    // 0.8.0 could share without the DJ name. That is no yes to it: show the switch.
    const prompt =
      windows &&
      saved?.enabled !== false &&
      !(saved?.named && accountKey(saved.guest));
    const next = currentChoice(profile, prompt, saved);
    // A preference change here or in another tab is still the same visit.
    if (metrics && next.enabled && profile === scope && saved.guest === guest) {
      changeConsent(metrics, next);
      update();
      return;
    }
    reset();
    scope = profile;
    unseen = prompt;
    if (next.enabled) startReporting(next, saved.guest, late);
  } catch {
    reset();
    scope = profile;
  }
  update();
}
export function configure(requested: Choice) {
  if (!ui.ready || !scope || scope !== id()) return false;
  const next = {
    ...requested,
    // Other web pages share this storage but cannot grant this permission.
    settings:
      requested.enabled &&
      (settingsSource ? requested.settings === true : consent.settings),
    cues:
      requested.enabled &&
      (settingsSource ? requested.cues === true : consent.cues === true),
  };
  try {
    if (!next.enabled && !windows) localStorage.removeItem(key);
    else if (!next.enabled)
      localStorage.setItem(key, JSON.stringify({ enabled: false }));
    else
      localStorage.setItem(
        key,
        JSON.stringify({
          ...next,
          scope,
          guest:
            windows || scope === "guest" ? guest || crypto.randomUUID() : "",
        }),
      );
    sync(true);
    return true;
  } catch {
    reset();
    update();
    return false;
  }
}
export function toggleUsage(option: UsageKey, checked: boolean) {
  if (option !== "usage.selecta" && !consent.enabled && !unseen) return false;
  const next = { ...consent, enabled: true, named: windows || consent.named };
  switch (option) {
    case "usage.selecta":
      next.enabled = checked;
      // Only the DJ app shows the notice covering changed setting names.
      next.settings = checked && !!settingsSource;
      break;
    case "usage.named":
      if (windows) return false;
      next.named = checked;
      break;
    default:
      return false;
  }
  if (!configure(next)) return false;
  settingsSource?.touch(option);
  return true;
}
/** The switch was on screen and left on. */
export function seen() {
  if (ui.unseen)
    configure({ enabled: true, named: true, settings: !!settingsSource });
}
let active = false;
export function activate(page: Surface, source?: UsageSettings) {
  if (!analyticsConfigured || active) return;
  active = true;
  surface = page;
  settingsSource = page === "desk" ? source : undefined;
  let closed = false;
  let stopListening: (() => void) | undefined;
  function storage(changed: string | null) {
    if (changed === key || changed === null) sync(true);
    else if (changed === "selecta-room-name") update();
  }
  const unsubscribe = subscribeAccount(() => {
    if (!ui.ready) return;
    if (id() !== scope) {
      try {
        if (!windows) localStorage.removeItem(key);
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
        const epoch = delivery(row);
        const enabled =
          action === "settings"
            ? consent.settings
            : action === "cues"
              ? !!cueReports
              : undefined;
        tail = tail.then(() => {
          if (epoch?.signal.aborted) return false;
          return invoke<boolean>("request", {
            req: { cmd: "selecta_analytics", action, row, enabled },
          }).catch(() => false);
        });
        return tail;
      };
      if (!(await native("available")) || closed) return;
    }
    if (closed) return;
    stopListening = listenStorage(storage);
    window.addEventListener("selecta-profile", update);
    sync(false);
  }
  void boot()
    .catch(() => {})
    .finally(() => {
      if (!closed && checking) {
        checking = false;
        listeners.forEach((f) => f());
      }
    });
  return () => {
    closed = true;
    active = false;
    checking = analyticsConfigured && windows;
    unsubscribe();
    stopListening?.();
    window.removeEventListener("selecta-profile", update);
    metrics?.flush(performance.now());
    reset();
    settingsSource = undefined;
    ui = { ready: false, name: "", unseen: false, desk: false };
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
