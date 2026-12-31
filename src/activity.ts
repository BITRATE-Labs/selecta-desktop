import type { Board, Snapshot } from "./api";
import { withPeople } from "./room-control.ts";

// Shared by the desk and the public room list. Only the deadline moves on
// pointer motion. A single timer checks it, even during a long drag.
const quiet = 120_000;
const listeners = new Set<(asleep: boolean) => void>();
let deadline = 0,
  timer = 0,
  busy = false,
  asleep = false,
  listening = false,
  fast = false;

function change(next: boolean) {
  if (next === asleep) return;
  asleep = next;
  for (const listener of listeners) listener(next);
}
function check() {
  timer = 0;
  if (busy) return;
  const left = deadline - performance.now();
  if (left > 0) timer = window.setTimeout(check, left);
  else change(true);
}
function wake() {
  deadline = performance.now() + quiet;
  if (!busy && !timer) timer = window.setTimeout(check, quiet);
  change(false);
}
function visible() {
  if (!document.hidden) wake();
}
export function onIdleChange(listener: (asleep: boolean) => void) {
  if (!listening) {
    listening = true;
    for (const event of ["pointerdown", "pointermove", "keydown", "wheel"])
      window.addEventListener(event, wake, { capture: true, passive: true });
    window.addEventListener("focus", visible);
    window.addEventListener("pageshow", visible);
    window.addEventListener("desk-changed", wake);
    document.addEventListener("visibilitychange", visible);
    wake();
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
export const idle = () => asleep;
// A performance can itself wake the window. Keep automatic source scans
// out of that transition even before React has displayed its first frame.
export const mayFinishArtwork = (s: Snapshot | undefined) =>
  !busy &&
  !document.hidden &&
  !!s &&
  !s.library_paused &&
  !s.importing.active &&
  !s.review &&
  !s.view.board.decks.some((d) => d.playing);
// Don't wake linked sources for new work while idle. The bounded queue of
// local cover reads can finish without requiring more keyboard input.
export const mayScan = (s: Snapshot | undefined) =>
  !asleep && mayFinishArtwork(s);
// Keep polling for changes made away from the keyboard. In particular,
// controller feedback and agent requests share the desk's snapshot.
export const slowReads = () => asleep && !fast;

const moving = (b: Board) =>
  !!b.sampler?.mask ||
  b.decks.some((d) => d.playing || d.holding || d.jog?.frames || d.jog?.touch);

function performing(s: Snapshot) {
  const local = s.audio.local;
  return !!(
    (s.review
      ? s.review.playing
      : moving(s.view.board) || (s.plan && moving(s.plan))) ||
    s.record ||
    s.recordings?.active ||
    s.audition != null ||
    s.cue_preview != null ||
    local.mic ||
    local.input.some((v) => v === 1)
  );
}

function sharingOrImporting(s: Snapshot) {
  return !!(
    withPeople(s.room) ||
    s.room?.arriving?.some(Boolean) ||
    s.importing.active ||
    s.copying?.some(Boolean) ||
    s.checking?.some(Boolean)
  );
}

function remoteControls(s: Snapshot) {
  return !!(
    s.controller ||
    s.controller_aside ||
    s.learning ||
    s.midi_targets?.length ||
    s.agent_enabled
  );
}

function monitoring(s: Snapshot) {
  // The audio thread starts an armed recording. Only a running take
  // needs fast display updates, handled by performing() above.
  return !!(
    s.headset ||
    s.obs?.connected ||
    s.audio.mic_open ||
    s.stems?.activity ||
    (!s.stems?.paused && s.stems?.decks.some((d) => d?.preparing))
  );
}

export function deskActivity(s: Snapshot) {
  const working = performing(s) || sharingOrImporting(s);
  const previousFast = fast;
  fast = remoteControls(s) || monitoring(s);
  if (
    working !== busy ||
    fast !== previousFast ||
    s.navigation?.length ||
    s.press ||
    s.agent_request
  ) {
    busy = working;
    wake();
  }
}

/** Schedule repeat work only. The caller still owns its initial read. A
 * dormant check runs once on return, then starts a fresh interval. */
export function periodicCheck(
  ms: number,
  read: () => void,
  { visibleOnly = false, idleMs = 0 } = {},
) {
  let interval = 0,
    period = -1;
  function schedule() {
    const next =
      visibleOnly && document.hidden
        ? 0
        : (idleMs ? slowReads() : asleep)
          ? idleMs
          : ms;
    if (next === period) return;
    const resume = period !== -1 && next === ms;
    period = next;
    window.clearInterval(interval);
    if (next) interval = window.setInterval(read, next);
    if (resume) read();
  }
  const off = onIdleChange(schedule);
  if (visibleOnly) document.addEventListener("visibilitychange", schedule);
  schedule();
  return () => {
    off();
    window.clearInterval(interval);
    document.removeEventListener("visibilitychange", schedule);
  };
}
