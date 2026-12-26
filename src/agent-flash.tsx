import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { hit } from "./midi-outlines";
import { settingFlashes } from "./agent-app";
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
/** A desk control by its MIDI id, else a setting or room control by name. */
function control(target: string) {
  const q = CSS.escape(target);
  return (
    document.querySelector<HTMLElement>('.desk [data-midi="' + q + '"]') ??
    document.querySelector<HTMLElement>(
      `[data-agent="${q}"],[data-id="${q}"],[data-setting="${q}"]`,
    )
  );
}
function box(seq: number, target: string, tint?: string | null): Box[] {
  const el = control(target);
  const r = el && hit(el);
  if (!r) return [];
  const t = tint && colour.test(tint) ? tint : undefined;
  return [{ seq, x: r.x, y: r.y, w: r.w, h: r.h, round: r.round, tint: t }];
}
let local = 0;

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
    const add = fresh.flatMap((f) => box(f.seq, f.target, f.tint));
    if (add.length) set((b) => [...b, ...add]);
  }, [list, last]);
  // Window settings an agent set: `view.zoom` marks `[data-setting="zoom"]`.
  useEffect(() => {
    const mark = (e: Event) => {
      const { keys, tint } = (
        e as CustomEvent<{ keys: string[]; tint?: string }>
      ).detail;
      // Layout switches are `pref-<key>`; others carry `data-setting`.
      const add = keys.flatMap((k) => {
        const key = k.replace(/^view\./, "");
        const seq = -++local;
        const found = box(seq, "pref-" + key, tint);
        return found.length ? found : box(seq, key, tint);
      });
      if (add.length) set((b) => [...b, ...add]);
    };
    settingFlashes.addEventListener("flash", mark);
    return () => settingFlashes.removeEventListener("flash", mark);
  }, []);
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
