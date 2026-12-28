import {
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { DisplayPreset } from "./layout";
import { setSetting, useSetting } from "./settings-store";
import { reset } from "./reset-setting";

const widths = {
  master: "view.masterMonitorWidth",
  visuals: "view.visualsMonitorWidth",
} as const;

export function MonitorPane({
  source,
  label,
  side,
  paired,
  row,
  children,
}: {
  source: keyof typeof widths;
  label: string;
  side: "left" | "right";
  paired: boolean;
  row?: "top" | "bottom";
  children: ReactNode;
}) {
  const preset = useContext(DisplayPreset);
  const scope = preset + ".stack";
  const shared = !!row;
  const ownsWidth = !shared || source === "master";
  const key = shared ? "view.monitorColumnWidth" : widths[source];
  const saved = useSetting(key, scope);
  const locked = useSetting("view.locked", preset);
  const panel = useRef<HTMLDivElement>(null);
  const [stack, measure] = useState({ width: 0, height: 0 });
  const [draft, preview] = useState<number>();
  const drag = useRef<{
    id: number;
    start: number;
    width: number;
    grip: HTMLDivElement;
  } | null>(null);
  const sign = side === "left" ? 1 : -1;
  useLayoutEffect(() => {
    if (!ownsWidth) return;
    const host = panel.current!.parentElement!;
    const read = () =>
      measure({ width: host.clientWidth, height: host.clientHeight });
    const observer = new ResizeObserver(read);
    read();
    observer.observe(host);
    return () => observer.disconnect();
  }, [ownsWidth]);

  // Keep at least half of the stack for the decks when both monitors show.
  // A narrow window only clamps the display, leaving the saved size intact.
  const split = paired && !shared;
  const max = Math.min(4096, Math.floor(stack.width * (split ? 0.25 : 0.38)));
  const min = Math.min(112, max);
  const clamp = (n: number) => Math.max(min, Math.min(max, Math.round(n)));
  // The picture takes half the stack height and has a 16:9 frame.
  const auto = shared
    ? Math.max(160, (stack.height * 8) / 9)
    : Math.min(420, stack.width * (split ? 0.18 : 0.23));
  const width = clamp(draft ?? (saved || auto));
  const save = (value: number) => setSetting(key, clamp(value), scope);
  const cancel = () => {
    const d = drag.current;
    if (!d) return;
    drag.current = null;
    if (d.grip.hasPointerCapture(d.id)) d.grip.releasePointerCapture(d.id);
    preview(undefined);
  };
  useLayoutEffect(() => {
    cancel();
    window.addEventListener("blur", cancel);
    return () => window.removeEventListener("blur", cancel);
  }, [side, paired, shared, locked, scope]);

  const grip = !locked && ownsWidth && (
    <div
      className="waveMonitorGrip"
      data-side={side}
      role="separator"
      aria-label={
        shared ? "Resize stacked monitors" : "Resize " + label + " monitor"
      }
      aria-orientation="vertical"
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={width}
      aria-valuetext={width + " px"}
      data-hint="Drag to resize · Double-click to reset"
      tabIndex={0}
      onPointerDown={(e) => {
        if (e.button !== 0 || drag.current) return;
        if (e.isTrusted) e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = {
          id: e.pointerId,
          start: e.clientX,
          width,
          grip: e.currentTarget,
        };
        e.currentTarget.focus({ preventScroll: true });
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (d?.id === e.pointerId)
          preview(clamp(d.width + sign * (e.clientX - d.start)));
      }}
      onPointerUp={(e) => {
        const d = drag.current;
        if (d?.id !== e.pointerId) return;
        const next = clamp(d.width + sign * (e.clientX - d.start));
        if (next !== d.width) save(next);
        cancel();
      }}
      onPointerCancel={cancel}
      onLostPointerCapture={cancel}
      onDoubleClick={() => reset([key + "@" + scope])}
      onKeyDown={(e) => {
        if (e.key === "Escape" && drag.current) cancel();
        else if (e.key === "Home") save(min);
        else if (e.key === "End") save(max);
        else if (e.key === "ArrowLeft" || e.key === "ArrowRight")
          save(
            width +
              sign * (e.key === "ArrowRight" ? 1 : -1) * (e.shiftKey ? 1 : 12),
          );
        else return;
        e.preventDefault();
        e.stopPropagation();
      }}
    />
  );

  // Both rows use the same grid track. One full-height grip moves its edge.
  return (
    <>
      <div
        className={"deckProgram " + side}
        data-monitor={source}
        data-monitor-row={row}
        ref={panel}
        style={ownsWidth ? { width } : undefined}
      >
        {children}
        {!shared && grip}
      </div>
      {shared && grip}
    </>
  );
}
