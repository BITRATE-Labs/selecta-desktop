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

// Distance along the actual outline, including each quarter circle, is
// linear in time. Rebuild only on resize. Short chords bound the corner
// error without running a JS frame loop or repainting the button.
function outline(w: number, h: number, radius: number) {
  const r = Math.min(radius, w / 2, h / 2);
  const length = 2 * (w + h - 4 * r) + 2 * Math.PI * r;
  const steps = Math.max(1, Math.ceil(1.5 * Math.sqrt(r)));
  let distance = 0;
  const frames: Keyframe[] = [];
  const add = (x: number, y: number, angle: number) =>
    frames.push({
      offset: Math.min(distance / length, 1),
      transform: "translate(" + x + "px," + y + "px) rotate(" + angle + "deg)",
    });
  add(r, 0, 0);
  for (let corner = 0; corner < 4; corner++) {
    const cx = corner < 2 ? w - r : r;
    const cy = corner === 0 || corner === 3 ? r : h - r;
    const line = (corner % 2 ? h : w) - 2 * r;
    distance += line;
    for (let j = line > 0 ? 0 : 1; j <= steps; j++) {
      const angle = 90 * (corner + j / steps);
      const a = (angle * Math.PI) / 180;
      if (j) distance += (Math.PI * r) / (2 * steps);
      add(cx + r * Math.sin(a), cy - r * Math.cos(a), angle);
    }
  }
  frames[frames.length - 1].offset = 1;
  return frames;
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
      const corner = getComputedStyle(track).borderTopLeftRadius;
      const radius = corner.endsWith("%")
        ? (Math.min(width, height) * parseFloat(corner)) / 100
        : parseFloat(corner);
      const path = outline(width, height, radius);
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
