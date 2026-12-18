import { useEffect, useLayoutEffect, useRef } from "react";
import { HZ, slide, act, type Deck, type Side } from "./api";
import type { Layout, Update } from "./layout";

import { changeScale } from "./visible-audio";
export function useWaveZoom(
  { zoom, detail }: Layout,
  patch: Update,
  maximum: number,
) {
  // Keep the wheel listener stable across transport updates. Small precision
  // trackpad deltas accumulate to a notch instead of flickering between zooms.
  const current = useRef({ zoom, patch, maximum });
  useLayoutEffect(() => {
    current.current = { zoom, patch, maximum };
  });
  useEffect(() => {
    if (!detail) return;
    let last = 0,
      accumulated = 0;
    const wheel = (e: WheelEvent) => {
      if (
        !(e.target instanceof Element) ||
        !e.target.closest(".wave.detail,.wave.overview") ||
        e.buttons ||
        !e.deltaY
      )
        return;
      if (document.querySelector("dialog[open],.learning")) return;
      e.preventDefault();
      const delta =
        e.deltaY * (e.deltaMode === 1 ? 36 : e.deltaMode === 2 ? 100 : 1);
      if (e.timeStamp - last > 160 || accumulated * delta < 0) accumulated = 0;
      last = e.timeStamp;
      accumulated += delta;
      if (Math.abs(accumulated) < 45) return;
      const v = current.current;
      const next = changeScale(v.zoom, accumulated > 0, v.maximum);
      accumulated = 0;
      if (next !== v.zoom) {
        v.zoom = next;
        v.patch({ zoom: next });
      }
    };
    document.addEventListener("wheel", wheel, { passive: false });
    return () => document.removeEventListener("wheel", wheel);
  }, [detail]);
}

// Within easy reach, drag the music under the needle. Out past the soft
// boundary, keep travelling without demanding another swipe.
export function scratchSpeed(distance: number, motion: number) {
  const t = Math.max(0, Math.min(1, (Math.abs(distance) - 50) / 75));
  const fine = Math.max(-2.5, Math.min(2.5, motion));
  return fine * (1 - t) + Math.sign(distance) * 3.5 * t * t;
}

type Grip = {
  pointer: number;
  move: (x: number, at: number) => void;
  end: (at?: number, raw?: number) => void;
};
export function useScrub(
  i: Side,
  d: Deck,
  overview: boolean,
  passive: boolean,
  disabled: boolean,
) {
  const active = useRef<Grip | undefined>(undefined);
  useLayoutEffect(() => {
    const cancel = () => active.current?.end();
    window.addEventListener("blur", cancel);
    document.addEventListener("visibilitychange", cancel);
    return () => {
      window.removeEventListener("blur", cancel);
      document.removeEventListener("visibilitychange", cancel);
      cancel();
    };
  }, [d.id, d.rev, i, disabled, overview]);
  return {
    active,
    grab(pointer: number, start: number, framesPerPixel: number) {
      active.current?.end();
      let x = start,
        prev = start,
        when = performance.now(),
        scheduled = 0;
      let scratching = false,
        speed = 0,
        lastSent = -1,
        at = -1;
      const tick = (t: number) => {
        if (!active.current || active.current.pointer !== pointer) return;
        if (t - when >= 15) {
          const dt = Math.min(40, t - when);
          when = t;
          if (overview) {
            if (at !== lastSent) {
              void slide(i, d, "scrub_to", at);
              lastSent = at;
            } else void slide(i, d, "scrub", 0);
          } else {
            // Distances are CSS pixels, rates are signed source seconds per
            // render second. A steady hand close to the grab holds still.
            const update = ((((prev - x) * framesPerPixel) / HZ) * 1000) / dt;
            const wanted = scratchSpeed(start - x, update);
            speed = Math.abs(wanted) < 0.0001 ? 0 : wanted;
            void slide(i, d, "scrub", speed);
            prev = x;
          }
        }
        scheduled = requestAnimationFrame(tick);
      };
      active.current = {
        pointer,
        move(next, frame) {
          x = next;
          at = frame;
          if (passive || scratching || Math.abs(x - start) < 3) return;
          scratching = true;
          when = performance.now() - 16;
          tick(performance.now());
        },
        end(target, raw) {
          cancelAnimationFrame(scheduled);
          active.current = undefined;
          // The moving overview used to round a drag to a whole beat
          // before the mixer could resolve phase. Keep the drop exactly
          // under the pointer. Paused cue placement and clicks still snap.
          if (target !== undefined && (!scratching || overview))
            void act(
              i,
              d,
              "seek",
              scratching && d.playing ? (raw ?? target) : target,
            );
          else if (scratching) void act(i, d, "end_scrub");
        },
      };
    },
  };
}
