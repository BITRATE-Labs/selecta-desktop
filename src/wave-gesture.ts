import { useEffect, useLayoutEffect, useRef } from "react";
import { HZ, slide, act, type Deck, type Side } from "./api";
import type { Layout, Update } from "./layout";

import { changeScale } from "./visible-audio";
import { chase } from "./scratch";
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
  // A released drag keeps paying what it owes. This stops it at once.
  const stop = useRef<(() => void) | undefined>(undefined);
  useLayoutEffect(() => {
    const cancel = () => {
      active.current?.end();
      stop.current?.();
    };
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
    grab(pointer: number, start: number, framesPerPixel: number, from: number) {
      active.current?.end();
      stop.current?.();
      let x = start,
        when = performance.now(),
        scheduled = 0;
      let scratching = false,
        released = false,
        lastSent = -1,
        at = -1;
      const travel = chase(from, d.length, framesPerPixel, HZ);
      const halt = () => {
        cancelAnimationFrame(scheduled);
        if (stop.current === finish) stop.current = undefined;
      };
      const finish = () => {
        halt();
        void act(i, d, "end_scrub");
      };
      const tick = (t: number) => {
        if (stop.current !== finish) return;
        if (t - when >= 15) {
          // The engine lease ends a speed after 90 ms on its own.
          const ran = Math.min(90, t - when);
          when = t;
          if (overview) {
            if (at !== lastSent) {
              void slide(i, d, "scrub_to", at);
              lastSent = at;
            } else void slide(i, d, "scrub", 0);
          } else {
            // Aim a little past the next tick so jitter undershoots
            // instead of rocking back and forth around the target.
            const speed = travel.tick(ran, Math.max(16, ran) * 1.25);
            if (released && !speed) {
              if (d.playing) return finish();
              // A stopped deck lands exactly on the target. The paid
              // travel can be a few pixels off at full speed.
              halt();
              return void act(i, d, "seek", travel.target);
            }
            void slide(i, d, "scrub", speed);
          }
        }
        scheduled = requestAnimationFrame(tick);
      };
      const grip: Grip = {
        pointer,
        move(next, frame) {
          travel.drag(x - next);
          x = next;
          at = frame;
          if (passive || scratching || Math.abs(x - start) < 3) return;
          scratching = true;
          when = performance.now() - 16;
          stop.current = finish;
          tick(performance.now());
        },
        end(target, raw) {
          if (active.current === grip) active.current = undefined;
          // Let go of the detail: finish the owed travel, then resume.
          if (scratching && !overview && target !== undefined) {
            released = true;
            return;
          }
          halt();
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
      active.current = grip;
    },
  };
}
