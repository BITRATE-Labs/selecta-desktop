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
  const layer = useRef<HTMLSpanElement>(null);
  const sync = () => {
    const spin = layer.current?.getAnimations()[0];
    if (!spin) return;
    // Leave room for reverse playback before the start of the animation.
    if (spin.currentTime == null || Number(spin.currentTime) < turn)
      spin.currentTime = turn * 100000 + (((initial / HZ) * 1000) % turn);
    spin.updatePlaybackRate(rate);
  };
  useLayoutEffect(sync, [initial, rate]);
  // Motion can be re-enabled from the OS while a deck is playing.
  return <span className="playGlint" ref={layer} onAnimationStart={sync} />;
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
