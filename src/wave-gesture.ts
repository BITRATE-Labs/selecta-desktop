import { useEffect, useLayoutEffect, useRef } from "react";
import { HZ, slide, act, type Deck, type Side } from "./api";
import type { Layout, Update } from "./layout";

import { changeScale } from "./visible-audio";
import { chase } from "./scratch";
import { current } from "./motion";
import { now, position } from "./transport-view";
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
  end: (click?: () => number | undefined) => void;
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
  }, [d.id, d.rev, i, disabled, overview, passive]);
  return {
    active,
    grab(pointer: number, start: number, framesPerPixel: number, from: number) {
      active.current?.end();
      let x = start,
        when = performance.now(),
        scheduled = 0;
      let scratching = false,
        lastSent = -1,
        at = -1;
      const travel = chase(from, d.length, framesPerPixel, HZ);
      let previousTick = -Infinity;
      const tick = (t: number) => {
        if (active.current !== grip) return;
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
            const frame = current(),
              head = frame?.decks[i],
              time = now();
            const observed =
              frame &&
              head &&
              frame.review === undefined &&
              frame.when >= previousTick &&
              time - frame.when <= 90 &&
              head.id === d.id &&
              head.rev === d.rev
                ? {
                    pos: position(head, time - frame.when, d.length),
                    speed: head.speed,
                    remaining: head.remaining,
                  }
                : undefined;
            previousTick = time;
            const speed = travel.tick(ran, Math.max(16, ran) * 1.25, observed);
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
          tick(performance.now());
        },
        end(click) {
          if (active.current !== grip) return;
          active.current = undefined;
          cancelAnimationFrame(scheduled);
          // Only the mixer knows how far it played before release.
          if (scratching) {
            void act(i, d, "end_scrub");
            return;
          }
          const target = click?.();
          if (target !== undefined) void act(i, d, "seek", target);
        },
      };
      active.current = grip;
    },
  };
}
