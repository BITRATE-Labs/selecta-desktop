import { useLayoutEffect, useRef, useState } from "react";
import { bpm, HZ } from "./api";
import type { DeckState } from "./deck-state";
import "./play-pulse.css";

// 33 1/3 rpm at the source tempo. The compositor moves one painted layer.
// No per-frame React updates, canvas paints or extra transport reads.
const turn = 1800;
function speed({ props: { s, i }, d }: DeckState) {
  if (d.jog?.touch) return d.jog.frames ? d.jog.velocity : 0;
  const rate = d.marks.bpm > 0 ? bpm(s.view.board, i) / d.marks.bpm : 1;
  if (d.jog?.reverse) return -rate;
  return d.jog?.frames ? rate * (1 + d.jog.velocity) : rate;
}

// The direction from the centre to a point that goes around the button at an
// even speed. While playing the button is as round as it gets, so every
// quarter of it is a straight part, an arc and a straight part, one of them
// empty. The next quarter is its mirror image.
export function lap(w: number, h: number, steps = 12) {
  const r = Math.min(w, h) / 2;
  const [x, y, arc] = [w / 2 - r, h / 2 - r, (Math.PI * r) / 2];
  const angle = (share: number) => {
    const d = share * (x + arc + y);
    const bend = Math.min(Math.max(d - x, 0), arc) / r;
    return (
      Math.atan2(
        Math.min(d, x) + r * Math.sin(bend),
        y - Math.max(d - x - arc, 0) + r * Math.cos(bend),
      ) *
      (180 / Math.PI)
    );
  };
  return Array.from({ length: 4 * steps + 1 }, (_, i) => {
    const quarter = Math.floor(i / steps);
    const share = (i % steps) / steps;
    const turned =
      quarter % 2
        ? 90 * (quarter + 1) - angle(1 - share)
        : 90 * quarter + angle(share);
    return { transform: "rotate(" + turned.toFixed(3) + "deg)" };
  });
}

function Sweep({ rate, position }: { rate: number; position: number }) {
  const [initial] = useState(position);
  const light = useRef<HTMLSpanElement>(null);
  const animation = useRef<Animation | undefined>(undefined);
  const speed = useRef(rate);
  useLayoutEffect(() => {
    speed.current = rate;
    animation.current?.updatePlaybackRate(rate);
  }, [rate]);
  useLayoutEffect(() => {
    const el = light.current!;
    const track = el.parentElement!;
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      if (!width || !height) {
        animation.current?.cancel();
        animation.current = undefined;
        return;
      }
      const path = lap(width, height);
      if (animation.current?.effect instanceof KeyframeEffect) {
        animation.current.effect.setKeyframes(path);
        return;
      }
      const spin = el.animate(path, {
        id: "sweepPlay",
        duration: turn,
        iterations: Infinity,
      });
      animation.current = spin;
      // Leave room for reverse playback before the animation's start.
      spin.currentTime = turn * 100000 + (((initial / HZ) * 1000) % turn);
      spin.updatePlaybackRate(speed.current);
    });
    observer.observe(track);
    return () => {
      observer.disconnect();
      animation.current?.cancel();
      animation.current = undefined;
    };
  }, [initial]);
  return <span ref={light} className="playGlint" />;
}

export function PlayPulse({ state }: { state: DeckState }) {
  const {
    d,
    running,
    waiting,
    props: { layout, s },
  } = state;
  if (!layout.playPulse || !running || waiting || s.review?.playing === false)
    return null;
  return (
    <span className="playPulse" aria-hidden="true">
      <Sweep
        key={d.rev + "." + d.starts}
        rate={speed(state)}
        position={d.pos}
      />
    </span>
  );
}
