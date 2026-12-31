import type { Venue } from "./visual-show.ts";
import { setupSeen, sawSetup } from "./performance-steps.ts";

// Only a deliberate switch from Practice can ask or start a stream. Reading
// preferences, reloading a window and joining a room never trigger this path.
export type PerformanceChoice = {
  name: string;
  venue: Venue;
  detail?: string;
  always: boolean;
  once?: boolean;
  start: (remember: boolean, current: () => boolean) => Promise<void>;
  cancel?: () => void;
};

type Source = () => Promise<PerformanceChoice | undefined>;
let source: Source | undefined;
let blocked: (() => boolean) | undefined;
let selected: PerformanceChoice | undefined;
let prompt: PerformanceChoice | undefined;
let settingUp = false;
let turn = 0;
const changed = new Set<() => void>();

export const pendingStreamName = () => selected?.name;
export const pendingStreamAlways = () => !!selected?.always;
type Mode = "ask" | "always" | "off";
let desktopMode: Mode = "off";
let desktopName = "";
// The toolbar needs the warning and the service's name only. Never cache an
// address or a launch callback here. A press re-reads the encrypted book.
export function notePerformanceMode(mode: Mode, name = "") {
  if (mode === desktopMode && name === desktopName) return;
  desktopMode = mode;
  desktopName = name;
  notify();
}
export const performanceMode = (): Mode =>
  selected ? (selected.always ? "always" : "ask") : desktopMode;
export const performanceName = () => desktopName;
export type Prompt = Pick<
  PerformanceChoice,
  "name" | "venue" | "detail" | "always" | "once"
>;
let visible: Prompt | undefined;
export const performancePrompt = () => visible;
export function watchPendingStream(notify: () => void) {
  changed.add(notify);
  return () => void changed.delete(notify);
}
function notify() {
  visible = prompt && {
    name: prompt.name,
    venue: prompt.venue,
    detail: prompt.detail,
    always: prompt.always,
    once: prompt.once,
  };
  for (const update of changed) update();
}
export function installPerformanceSource(
  read: Source | undefined,
  busy: () => boolean,
) {
  source = read;
  blocked = busy;
  return () => {
    if (blocked !== busy) return;
    source = blocked = undefined;
    settingUp = false;
    notePerformanceMode("off");
    disarmStream();
  };
}

export function disarmStream() {
  ++turn;
  const previous = selected;
  if (!previous && !prompt) return;
  selected = prompt = undefined;
  previous?.cancel?.();
  notify();
}
export function askBeforeStreaming() {
  if (selected?.always) {
    selected.always = false;
    notify();
  }
}

// Browser profiles are only valid for their current pairing. Token-bearing
// destinations also expire after one use. Neither state goes into storage.
export function queuePerformanceStream(
  event: Event,
  name: string,
  venue: Venue,
  start: () => Promise<void>,
  cancel?: () => void,
  once = false,
) {
  if (!event.isTrusted || event.type !== "click")
    throw Error("Confirm the stream in Selecta.");
  if (selected) throw Error("Deselect the previous stream first.");
  const choice = { name, venue, start, cancel, always: false, once };
  selected = choice;
  notify();
  return () => {
    if (selected === choice) disarmStream();
  };
}

// Closing the dialog normally releases Program immediately. On an approved
// start keep it through the profile check and until the output takes over.
const retire = new Set<() => void>();
let starting = 0;
export function retireProgram(close: () => void) {
  if (starting) retire.add(close);
  else close();
}
export function keepProgram() {
  ++starting;
  return () => {
    if (--starting) return;
    for (const close of retire) close();
    retire.clear();
  };
}

async function launch(choice: PerformanceChoice, always: boolean) {
  const id = turn;
  const done = keepProgram();
  if (choice.once) selected = undefined;
  choice.always = always && !choice.once;
  notify();
  try {
    await choice.start(choice.always, () => id === turn);
  } catch (error) {
    if (choice === selected) askBeforeStreaming();
    throw error;
  } finally {
    done();
  }
}
export function stayOffline() {
  ++turn;
  if (!prompt) return;
  if (prompt.once) return disarmStream();
  prompt = undefined;
  notify();
}
export async function answerPerformanceStream(
  event: Event,
  goLive: boolean,
  always: boolean,
) {
  if (!goLive) return stayOffline();
  const choice = prompt;
  if (!choice || !event.isTrusted || event.type !== "click") return;
  if (blocked?.()) return stayOffline();
  prompt = undefined;
  await launch(choice, always || choice.always);
}

// The setup and the go-live question take turns, never both at once.
export const performanceSetup = () => settingUp;
export function showPerformanceSetup() {
  sawSetup();
  settingUp = true;
  stayOffline();
  notify();
}
export function closePerformanceSetup() {
  settingUp = false;
  notify();
}
function ask(choice: PerformanceChoice) {
  settingUp = false;
  prompt = choice;
  notify();
}
/** Only shows the question. Its own button is what starts a stream. */
export async function askToGoLive() {
  const id = ++turn;
  const choice = selected ?? (await source?.());
  if (id !== turn || blocked?.()) return;
  if (choice) ask(choice);
}
export async function startPerformanceStream(
  event: Event | undefined,
  wasPerformance: boolean,
  performance: boolean,
) {
  if (!performance) return stayOffline();
  if (
    wasPerformance ||
    !event?.isTrusted ||
    event.type !== "click" ||
    blocked?.()
  )
    return;
  const id = ++turn;
  const choice = selected ?? (await source?.());
  if (id !== turn || blocked?.()) return;
  if (choice?.always) return launch(choice, true);
  // Without the Visuals tools there is nobody to show it.
  if (blocked && !setupSeen()) return showPerformanceSetup();
  if (choice) ask(choice);
}
if (typeof window !== "undefined")
  window.addEventListener("pagehide", disarmStream);
