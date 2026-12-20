import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { hit } from "./midi-outlines";
import "./agent-flash.css";

/** Recent agent actions from the snapshot: which control, in what colour. */
export type AgentFlash = { seq: number; target: string; tint?: string | null };
type Box = {
  seq: number;
  x: number;
  y: number;
  w: number;
  h: number;
  round: boolean;
  tint?: string;
};
const colour = /^#[0-9a-f]{6}$/i;

/** One outline per agent action, drawn like the MIDI Learn boxes and faded
 * out. Renders nothing when no agent is acting; never takes focus or input. */
export function AgentFlashes({ list }: { list?: AgentFlash[] }) {
  const seen = useRef(0);
  const [boxes, set] = useState<Box[]>([]);
  const last = list?.at(-1)?.seq ?? 0;
  useEffect(() => {
    if (!list || last <= seen.current) return;
    const fresh = list.filter((f) => f.seq > seen.current);
    seen.current = last;
    const add = fresh.flatMap((f) => {
      const el = document.querySelector<HTMLElement>(
        '.desk [data-midi="' + CSS.escape(f.target) + '"]',
      );
      const r = el && hit(el);
      if (!r) return [];
      const tint = f.tint && colour.test(f.tint) ? f.tint : undefined;
      return [
        { seq: f.seq, x: r.x, y: r.y, w: r.w, h: r.h, round: r.round, tint },
      ];
    });
    if (add.length) set((b) => [...b, ...add]);
  }, [list, last]);
  if (!boxes.length) return null;
  return createPortal(
    <div className="agentFlashes" aria-hidden="true">
      {boxes.map((b) => (
        <i
          key={b.seq}
          className={b.round ? "round" : undefined}
          style={
            {
              left: b.x,
              top: b.y,
              width: b.w,
              height: b.h,
              ...(b.tint ? { "--flash": b.tint } : {}),
            } as React.CSSProperties
          }
          onAnimationEnd={() =>
            set((all) => all.filter((x) => x.seq !== b.seq))
          }
        />
      ))}
    </div>,
    document.body,
  );
}
