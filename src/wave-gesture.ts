import { useEffect, useLayoutEffect, useRef } from "react";
import { act, issue, type Deck, type Side } from "./api";
import type { Layout, Update } from "./layout";

import { changeScale } from "./visible-audio";
import { pointerTravel, rimImpulse } from "./scratch";
import { followPointer } from "./wave-follow";
import { waveAudition } from "./wave-audition";
import type { SnapMotion } from "./snap-motion";
import { getSetting } from "./settings-store";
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
        !e.target.closest(".wave.detail") ||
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

type Position = Pick<PointerEvent, "clientX" | "clientY">;
export type WaveClick =
  number | { at: number; done: Promise<true | void>; motion: SnapMotion };
type Grip = {
  pointer: number;
  fine: boolean;
  rim: boolean;
  move: (position: Position, at: number) => void;
  end: (
    click?: (playing: boolean) => WaveClick | undefined,
    release?: Position,
    releaseAt?: number,
    snap?: (at: number) => number | undefined,
  ) => void;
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
    if (
      (!d.playing || d.holding || d.jog?.touch || d.jog?.reverse) &&
      active.current?.rim
    )
      active.current.end();
  }, [d.playing, d.holding, d.jog?.touch, d.jog?.reverse]);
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
    grab(
      {
        pointerId: pointer,
        clientX: start,
        clientY: top,
        shiftKey: shift,
      }: Position & Pick<PointerEvent, "pointerId" | "shiftKey">,
      framesPerPixel: number,
      from: number,
    ) {
      active.current?.end();
      const fine = getSetting("gesture.fine") !== shift;
      const rim = fine && d.playing && !passive;
      const level = getSetting("gesture.scratchLevel");
      const spin = getSetting("gesture.backspin");
      const gain = getSetting(fine ? "gesture.rimGain" : "gesture.scrubGain");
      const threshold = getSetting("gesture.dragThreshold");
      const travel = pointerTravel(
        start,
        from,
        d.length,
        framesPerPixel,
        overview,
        fine,
        performance.now(),
        gain,
      );
      // A paused overview is a position picker. No jog command, preview
      // sound or keepalive, even if the track starts during the gesture.
      const silent = overview && !d.playing;
      // A vertical flick in a paused overview must never become a live start.
      const moved = (p: Position) =>
        Math.abs(p.clientX - start) >= threshold ||
        (silent && Math.abs(p.clientY - top) >= 3);
      const follow = followPointer(i, d);
      const commands = new AbortController();
      let dragged = false,
        sent = false,
        scheduled = 0;
      let at = from;
      const audition =
        silent || rim || passive
          ? undefined
          : waveAudition(
              i,
              d,
              follow,
              from,
              overview,
              fine,
              level,
              commands.signal,
            );
      // Keep just the unsent distance while the desk is busy. Never pin a
      // playing waveform to an absolute frame or renew an idle rim gesture.
      let lastX = start,
        nextX = start,
        pending = false;
      const bend = () => {
        scheduled = 0;
        if (lastX === nextX || pending) return;
        const value = rimImpulse(nextX - lastX, overview, gain);
        lastX = nextX;
        if (!sent) follow.resume();
        sent = true;
        pending = true;
        void issue(
          "control",
          {
            change: {
              op: "wheel",
              side: i,
              id: d.id,
              rev: d.rev,
              value,
              rim_only: true,
            },
          },
          undefined,
          commands.signal,
        ).finally(() => {
          pending = false;
          if (!commands.signal.aborted && nextX !== lastX && !scheduled)
            scheduled = requestAnimationFrame(bend);
        });
      };
      const tick = () => {
        scheduled = 0;
        if (active.current !== grip) return;
        if (!audition) {
          follow.move(at);
          return;
        }
        sent = audition.play(at);
        if (sent) scheduled = requestAnimationFrame(tick);
      };
      const releaseDrag = (
        release: Position,
        absolute?: number,
        snap?: (at: number) => number | undefined,
      ) => {
        const now = performance.now();
        at = travel.move(release.clientX, absolute ?? at, now);
        if (silent) {
          if (!fine) at = snap?.(at) ?? at;
          follow.release(at, act(i, d, "seek", at));
          return;
        }
        if (audition?.paused) {
          audition.land(at);
          return;
        }
        const speed = spin
          ? travel.coast(
              now,
              getSetting("gesture.flickSpeed"),
              getSetting("gesture.spinGain"),
            )
          : 0;
        const done = issue("control", {
          change: {
            op: "end_scrub",
            side: i,
            id: d.id,
            rev: d.rev,
            value: speed,
            scrub_end: at,
            ...(speed && {
              pointer_move: {
                frames: Math.round(getSetting("gesture.spinTime") / 5) * 240,
                level,
                overview: false,
              },
            }),
          },
        });
        if (speed || (d.jog?.slip && d.playing)) follow.clear();
        else follow.release(at, done);
        return;
      };
      const finishClick = (target?: WaveClick) => {
        if (target === undefined) return;
        if (typeof target === "number") {
          const done = act(i, d, "seek", target);
          if (!passive) follow.release(target, done);
        } else if (!passive) {
          follow.release(target.at, target.done, target.motion);
        }
      };
      const grip: Grip = {
        pointer,
        fine,
        rim,
        move(next, absolute) {
          if (passive || (!dragged && !moved(next))) return;
          if (rim) {
            nextX = next.clientX;
            if (!dragged) bend();
            else if (!pending && !scheduled)
              scheduled = requestAnimationFrame(bend);
            dragged = true;
            return;
          }
          at = travel.move(next.clientX, absolute, performance.now());
          dragged = true;
          if (!scheduled) {
            if (!sent && !silent) tick();
            else scheduled = requestAnimationFrame(tick);
          }
        },
        end(click, release, absolute, snap) {
          if (active.current !== grip) return;
          active.current = undefined;
          cancelAnimationFrame(scheduled);
          scheduled = 0;
          if (rim && click && release && (dragged || moved(release))) {
            nextX = release.clientX;
            bend();
            return;
          }
          commands.abort();
          if (!click || !release) {
            follow.clear();
            if (sent && !rim) void act(i, d, "end_scrub");
            return;
          }
          if (!passive && (dragged || moved(release))) {
            return releaseDrag(release, absolute, snap);
          }
          finishClick(click(d.playing));
        },
      };
      active.current = grip;
    },
  };
}
