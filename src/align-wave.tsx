import { waveStart } from "./wave-markers";
import {
  createContext,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { clock, type Side } from "./api";
import { current } from "./motion";
import { atScreen, now, type WaveId } from "./transport-view";

import type { Point } from "./smart-snap";
type Alignment = {
  sides: Side[];
  marks: Point[][];
  index: number[];
  first?: { lane: number; point: number };
  choose: (lane: number, point: number) => void;
};
const Active = createContext<Alignment | null>(null);
export const SetAlignment = createContext<(value: Alignment | null) => void>(
  () => {},
);

export function AlignmentProvider({ children }: { children: ReactNode }) {
  const [active, set] = useState<Alignment | null>(null);
  return (
    <SetAlignment.Provider value={set}>
      <Active.Provider value={active}>{children}</Active.Provider>
    </SetAlignment.Provider>
  );
}

export function AlignWave({
  wave,
  overview,
  playhead,
  span,
  width,
}: {
  wave: WaveId;
  overview: boolean;
  playhead: number;
  span: number;
  width: number;
}) {
  const active = useContext(Active);
  const lane = active?.sides.findIndex((side) => side === wave.side) ?? -1;
  if (!active || lane < 0 || !width || !span) return null;
  return (
    <Targets
      wave={wave}
      overview={overview}
      playhead={playhead}
      span={span}
      width={width}
      points={active.marks[lane]}
      suggested={active.index[lane]}
      selected={active.first?.lane === lane ? active.first.point : -1}
      moving={!!active.first && active.first.lane !== lane}
      pick={(j) => active.choose(lane, j)}
    />
  );
}

function Targets({
  wave,
  overview,
  playhead,
  span,
  width,
  points,
  selected,
  suggested,
  moving,
  pick,
}: {
  wave: WaveId;
  overview: boolean;
  playhead: number;
  span: number;
  width: number;
  points: Point[];
  selected: number;
  suggested: number;
  moving: boolean;
  pick: (j: number) => void;
}) {
  const strip = useRef<HTMLDivElement>(null);
  const label = useRef<HTMLSpanElement>(null);
  const pointer = useRef<number | undefined>(undefined);
  const hit = useRef(-1);
  const { side, id, rev, length, pos, fixed } = wave;
  useLayoutEffect(() => {
    const el = strip.current!,
      tip = label.current!;
    const identity = { side, id, rev, length, pos, fixed };
    let frame = 0,
      lastHead = -1;
    let lastMouse: number | undefined;
    const paint = () => {
      const head = atScreen(current(), identity, now());
      if (head === lastHead && pointer.current === lastMouse) return;
      lastHead = head;
      lastMouse = pointer.current;
      const start = overview ? 0 : waveStart(head, span, playhead);
      let nearest = -1,
        distance = 19;
      const mouse = pointer.current;
      for (let j = 0; j < points.length; j++) {
        const point = points[j];
        const x = ((point.at - start) * width) / span;
        const mark = el.children[j] as HTMLElement;
        const hidden = point.at <= head || x < 0 || x > width;
        if (mark.hidden !== hidden) mark.hidden = hidden;
        if (hidden) continue;
        mark.style.transform = "translateX(" + x + "px)";
        if (mouse !== undefined && Math.abs(mouse - x) < distance) {
          nearest = j;
          distance = Math.abs(mouse - x);
        }
      }
      if (hit.current !== nearest) {
        el.children[hit.current]?.classList.remove("hot");
        hit.current = nearest;
        el.parentElement?.classList.toggle("aiming", nearest >= 0);
        tip.hidden = nearest < 0;
        if (nearest >= 0) {
          el.children[nearest].classList.add("hot");
          tip.textContent =
            (moving ? "Move " : "Anchor ") +
            (side + 1) +
            " · " +
            points[nearest].name +
            " · " +
            clock(points[nearest].at);
        }
      }
      if (nearest >= 0) {
        const x = ((points[nearest].at - start) * width) / span;
        tip.style.left = x < width / 2 ? x + 9 + "px" : "auto";
        tip.style.right = x >= width / 2 ? width - x + 9 + "px" : "auto";
        tip.style.maxWidth = Math.max(0, Math.max(x, width - x) - 12) + "px";
      }
    };
    // Keep hit testing on the transport clock used by the canvas, including
    // when a playing cue moves under a stationary pointer.
    const tick = () => {
      paint();
      frame = requestAnimationFrame(tick);
    };
    hit.current = -1;
    tip.hidden = true;
    el.parentElement?.classList.remove("aiming");
    tick();
    const area = el.parentElement!;
    const aim = (e: PointerEvent) => {
      pointer.current = e.clientX - area.getBoundingClientRect().left;
      paint();
    };
    const leave = () => {
      pointer.current = undefined;
      paint();
    };
    area.addEventListener("pointermove", aim);
    area.addEventListener("pointerdown", aim);
    area.addEventListener("pointerleave", leave);
    return () => {
      cancelAnimationFrame(frame);
      el.children[hit.current]?.classList.remove("hot");
      area.removeEventListener("pointermove", aim);
      area.removeEventListener("pointerdown", aim);
      area.removeEventListener("pointerleave", leave);
    };
  }, [
    side,
    id,
    rev,
    length,
    pos,
    fixed,
    width,
    playhead,
    span,
    overview,
    points,
    moving,
  ]);
  return (
    <div
      className="alignTargets"
      aria-label={"Align deck " + (side + 1)}
      role="group"
      onPointerDown={(e) => {
        e.stopPropagation();
        if (e.button === 0 && hit.current >= 0) pick(hit.current);
      }}
      onClick={(e) => e.stopPropagation()}
    >
      <div ref={strip}>
        {points.map((p, j) => (
          <i
            key={p.at}
            data-at={p.at}
            data-suggested={suggested === j || undefined}
            data-picked={selected === j || undefined}
            role="button"
            tabIndex={overview ? 0 : -1}
            aria-pressed={selected === j}
            aria-label={
              (moving ? "Move deck " : "Anchor deck ") +
              (side + 1) +
              " · " +
              p.name +
              " · " +
              clock(p.at, true)
            }
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                e.stopPropagation();
                if (!e.repeat) pick(j);
              }
            }}
          />
        ))}
      </div>
      <span ref={label} hidden />
    </div>
  );
}
