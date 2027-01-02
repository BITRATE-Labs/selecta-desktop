import { useLayoutEffect, useRef } from "react";
import { issue, type Listen } from "./api";
import { glide } from "./glide";
import { recordingClock as clock } from "./mix-labels";
import { replaySpace } from "./replay-transport";
import { current } from "./motion";
import { now, reviewFrame } from "./transport-view";

const rangeKeys = new Set([
  "ArrowLeft",
  "ArrowRight",
  "ArrowUp",
  "ArrowDown",
  "Home",
  "End",
  "PageUp",
  "PageDown",
]);

// Native range input owns the thumb. Only the clock and the needle need to
// follow it while dragging. Rebuilding a replay may require seconds of effect
// history, so never put one seek per pointer event onto the command queue.
export function useReplayScrub(review: Listen, total: number) {
  const listen = useRef<HTMLButtonElement>(null);
  const chart = useRef<HTMLDivElement>(null);
  const line = useRef<HTMLElement>(null);
  const slider = useRef<HTMLInputElement>(null);
  const time = useRef<HTMLSpanElement>(null);
  // The frame on the clock. The thumb stays behind while it plays.
  const shownAt = useRef(0);
  const update = useRef<(snapshot: Listen) => void>(undefined);
  const key = review.key;
  useLayoutEffect(() => {
    const button = listen.current!;
    const lanes = chart.current!;
    const input = slider.current!;
    const needle = glide(line.current!, "translateX(0)", "translateX(100%)");
    const timer = time.current!;
    // Put in once and then changed in place. A new text node each frame makes
    // the window work out the style of every element again.
    const shown = document.createTextNode("");
    timer.replaceChildren(shown);
    let state: Listen;
    let drag:
      | {
          id: number | string;
          resume: boolean;
          origin: number;
          preview?: number;
          lane: boolean;
          changed: boolean;
        }
      | undefined;
    let cancelled: number | string | undefined;
    let pending: { at: number; resume: boolean; seeks: number } | undefined;
    let idle = 0;
    let raf = 0;
    shownAt.current = -1;

    function paint() {
      raf = 0;
      const packet = current();
      const follow =
        state.playing &&
        !state.buffering &&
        !state.playback_issue &&
        !drag &&
        !pending;
      const at = drag
        ? input.valueAsNumber
        : (pending?.at ??
          (follow && packet?.seeks === state.seeks
            ? Math.round(reviewFrame(packet, now(), state.cursor, total))
            : state.cursor));
      // While it plays, only as often as the thumb can be seen to move. Each
      // change paints the whole width of the window again.
      const behind = Math.abs(input.valueAsNumber - at);
      if (!drag && behind > (follow ? total / 8000 : 0))
        input.valueAsNumber = at;
      if (at !== shownAt.current) {
        shownAt.current = at;
        needle.to(at / total);
        shown.data = clock(at, true);
        input.setAttribute("aria-valuetext", shown.data);
      }
      if (follow) schedule();
    }
    function schedule() {
      if (!raf) raf = requestAnimationFrame(paint);
    }
    update.current = (snapshot) => {
      state = snapshot;
      if (pending && snapshot.seeks >= pending.seeks) pending = undefined;
      schedule();
    };
    function start(id: number | string, lane = false) {
      if (drag) return;
      cancelled = undefined;
      // An arrow key steps from the frame on the clock.
      if (shownAt.current >= 0) input.valueAsNumber = shownAt.current;
      const resume = pending?.resume ?? state.playing;
      drag = {
        id,
        resume,
        origin: pending?.at ?? state.cursor,
        lane,
        changed: false,
      };
      timer.dataset.preview = "";
      if (resume) void issue("listen", { key, playing: false });
    }
    function commit(resume: boolean) {
      const at = input.valueAsNumber;
      // Releases can arrive before an earlier seek has finished warming up.
      pending = { at, resume, seeks: (pending?.seeks ?? state.seeks) + 1 };
      void issue("seek", { key, at, playing: resume });
    }
    function move() {
      if (drag) {
        drag.changed = true;
        window.clearTimeout(idle);
        idle = window.setTimeout(() => {
          if (!drag || drag.preview === input.valueAsNumber) return;
          drag.preview = input.valueAsNumber;
          commit(false);
        }, 1000);
      } else if (cancelled === undefined)
        commit(pending?.resume ?? state.playing); // accessibility action
      schedule();
    }
    function finish(save: boolean) {
      if (!drag) return;
      // Escape or focus loss can precede the physical release. Ignore
      // any remaining native slider input from the cancelled gesture.
      if (!save) cancelled = drag.id;
      window.clearTimeout(idle);
      const { resume, changed, origin, preview } = drag;
      drag = undefined;
      delete timer.dataset.preview;
      if (!save && preview !== undefined) {
        input.valueAsNumber = origin;
        commit(resume);
      } else if (save && changed && preview !== input.valueAsNumber)
        commit(resume);
      else if (resume) {
        if (pending) pending.resume = true;
        void issue("listen", { key, playing: true });
      }
      schedule();
    }
    const down = (e: PointerEvent) => {
      if (e.button === 0 && e.isPrimary) start(e.pointerId);
    };
    const laneMove = (e: PointerEvent) => {
      if (!drag?.lane || drag.id !== e.pointerId) return;
      const box = lanes.getBoundingClientRect();
      if (!box.width) return;
      const at = Math.max(
        0,
        Math.min(
          total - 1,
          Math.floor(((e.clientX - box.left) * total) / box.width),
        ),
      );
      if (at === input.valueAsNumber) return;
      input.valueAsNumber = at;
      move();
    };
    const laneDown = (e: PointerEvent) => {
      if (
        drag ||
        !e.isPrimary ||
        e.button !== 0 ||
        (e.target as Element).closest("button")
      )
        return;
      e.preventDefault();
      input.focus({ preventScroll: true });
      if (e.isTrusted) lanes.setPointerCapture(e.pointerId);
      start(e.pointerId, true);
      laneMove(e);
    };
    const up = (e: PointerEvent) => {
      if (drag?.id === e.pointerId) finish(e.type === "pointerup");
      if (cancelled === e.pointerId) cancelled = undefined;
    };
    const keyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && drag) {
        e.preventDefault();
        finish(false);
      } else if (rangeKeys.has(e.key) && !e.repeat) start(e.key);
    };
    const keyUp = (e: KeyboardEvent) => {
      if (drag?.id === e.key) finish(true);
      if (cancelled === e.key) cancelled = undefined;
    };
    const cancel = () => finish(false);
    const space = (e: KeyboardEvent) => {
      if (!drag) replaySpace(e, button, input);
    };
    lanes.addEventListener("pointerdown", laneDown);
    lanes.addEventListener("pointermove", laneMove);
    input.addEventListener("pointerdown", down);
    input.addEventListener("input", move);
    input.addEventListener("keydown", keyDown);
    input.addEventListener("blur", cancel);
    window.addEventListener("keydown", space);
    window.addEventListener("pointerup", up, true);
    window.addEventListener("pointercancel", up, true);
    window.addEventListener("keyup", keyUp, true);
    window.addEventListener("blur", cancel);
    return () => {
      window.clearTimeout(idle);
      lanes.removeEventListener("pointerdown", laneDown);
      lanes.removeEventListener("pointermove", laneMove);
      cancelAnimationFrame(raf);
      needle.stop();
      input.removeEventListener("pointerdown", down);
      input.removeEventListener("input", move);
      input.removeEventListener("keydown", keyDown);
      input.removeEventListener("blur", cancel);
      window.removeEventListener("keydown", space);
      window.removeEventListener("pointerup", up, true);
      window.removeEventListener("pointercancel", up, true);
      window.removeEventListener("keyup", keyUp, true);
      window.removeEventListener("blur", cancel);
      update.current = undefined;
    };
  }, [key, total]);
  useLayoutEffect(() => update.current?.(review), [review]);
  return { line, slider, time, chart, listen, shownAt };
}
