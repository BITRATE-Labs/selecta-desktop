import { useLayoutEffect, useRef } from "react";
import { clock, issue, type Listen } from "./api";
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
  const line = useRef<HTMLElement>(null);
  const slider = useRef<HTMLInputElement>(null);
  const time = useRef<HTMLSpanElement>(null);
  const update = useRef<(snapshot: Listen) => void>(undefined);
  const key = review.key;
  useLayoutEffect(() => {
    const input = slider.current!;
    const needle = line.current!;
    const timer = time.current!;
    let state: Listen;
    let drag:
      { id: number | string; resume: boolean; changed: boolean } | undefined;
    let cancelled: number | string | undefined;
    let pending: { at: number; resume: boolean; seeks: number } | undefined;
    let raf = 0;
    let last = -1;

    function paint() {
      raf = 0;
      const packet = current();
      const follow = state.playing && !drag && !pending;
      const at = drag
        ? input.valueAsNumber
        : (pending?.at ??
          (follow && packet?.seeks === state.seeks
            ? Math.round(reviewFrame(packet, now(), state.cursor, total))
            : state.cursor));
      if (!drag && input.valueAsNumber !== at) input.valueAsNumber = at;
      if (at !== last) {
        last = at;
        needle.style.transform = "translate3d(" + (100 * at) / total + "%,0,0)";
        timer.textContent = clock(at, true);
        input.setAttribute("aria-valuetext", timer.textContent);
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
    function start(id: number | string) {
      if (drag) return;
      cancelled = undefined;
      const resume = pending?.resume ?? state.playing;
      drag = { id, resume, changed: false };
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
      if (drag) drag.changed = true;
      else if (cancelled === undefined)
        commit(pending?.resume ?? state.playing); // accessibility action
      schedule();
    }
    function finish(save: boolean) {
      if (!drag) return;
      // Escape or focus loss can precede the physical release. Ignore
      // any remaining native slider input from the cancelled gesture.
      if (!save) cancelled = drag.id;
      const { resume, changed } = drag;
      drag = undefined;
      delete timer.dataset.preview;
      if (save && changed) commit(resume);
      else if (resume) void issue("listen", { key, playing: true });
      schedule();
    }
    const down = (e: PointerEvent) => {
      if (e.button === 0 && e.isPrimary) start(e.pointerId);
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
    input.addEventListener("pointerdown", down);
    input.addEventListener("input", move);
    input.addEventListener("keydown", keyDown);
    input.addEventListener("blur", cancel);
    window.addEventListener("pointerup", up, true);
    window.addEventListener("pointercancel", up, true);
    window.addEventListener("keyup", keyUp, true);
    window.addEventListener("blur", cancel);
    return () => {
      cancelAnimationFrame(raf);
      input.removeEventListener("pointerdown", down);
      input.removeEventListener("input", move);
      input.removeEventListener("keydown", keyDown);
      input.removeEventListener("blur", cancel);
      window.removeEventListener("pointerup", up, true);
      window.removeEventListener("pointercancel", up, true);
      window.removeEventListener("keyup", keyUp, true);
      window.removeEventListener("blur", cancel);
      update.current = undefined;
    };
  }, [key, total]);
  useLayoutEffect(() => update.current?.(review), [review]);
  return { line, slider, time };
}
