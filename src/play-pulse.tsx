import { useLayoutEffect, useRef, useState } from "react";
import { bpm, HZ } from "./api";
import type { DeckState } from "./deck-state";
import "./play-pulse.css";

// 33 1/3 rpm at the source tempo. The compositor turns one painted layer.
// No per-frame React updates, canvas paints or extra transport reads.
const turn = 1800;
function speed({ props: { s, i }, d }: DeckState) {
  if (d.jog?.touch) return d.jog.frames ? d.jog.velocity : 0;
  const rate = d.marks.bpm > 0 ? bpm(s.view.board, i) / d.marks.bpm : 1;
  if (d.jog?.reverse) return -rate;
  return d.jog?.frames ? rate * (1 + d.jog.velocity) : rate;
}

function Sweep({ rate, position }: { rate: number; position: number }) {
  // Capture once per transport start. Resetting the angle on every slower
  // desk snapshot would visibly rewind the sweep between updates.
  const [initial] = useState(position);
  const animation = useRef<Animation | undefined>(undefined);
  useLayoutEffect(() => {
    animation.current?.updatePlaybackRate(rate);
  }, [rate]);
  // Reading animations during a track change forces layout of the desk.
  // Wait for CSS to start the sweep, including after reduced motion changes.
  return (
    <span
      className="playGlint"
      onAnimationStart={(event) => {
        const spin = event.currentTarget.getAnimations()[0];
        if (!spin) return;
        animation.current = spin;
        // Leave room for reverse playback before the animation's start.
        spin.currentTime = turn * 100000 + (((initial / HZ) * 1000) % turn);
        spin.updatePlaybackRate(rate);
      }}
    />
  );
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
