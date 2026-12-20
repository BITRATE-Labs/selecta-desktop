import { useRef, useEffect } from "react";
import { initial, type Layout, type Update, type View } from "./layout";

// Stored sizes are at the default text size.
const scale = () =>
  Number(
    getComputedStyle(document.documentElement).getPropertyValue("--text-scale"),
  ) || 1;
type Drag = {
  id: number;
  start: number;
  size: number;
  saved: number;
  grip: HTMLElement;
};
export function LibraryDivider({
  layout,
  mode,
  patch,
  upper = false,
}: {
  layout: Layout;
  mode: View;
  patch: Update;
  upper?: boolean;
}) {
  const drag = useRef<Drag | null>(null);
  const stack = mode === "stack" && layout.detail;
  const key = stack ? "waveHeight" : "height";
  const min = stack ? 84 : 266,
    max = stack ? 360 : 750;
  const size = layout[key];
  const set = (v: number) =>
    patch({ [key]: Math.max(min, Math.min(max, Math.round(v))) });
  const actual = (el: HTMLElement) => {
    const panel = el
      .closest("main")
      ?.querySelector(stack ? ".stacked" : ".performance");
    return panel ? panel.getBoundingClientRect().height / scale() : size;
  };
  const stop = () => {
    const d = drag.current;
    drag.current = null;
    if (!d) return;
    d.grip.classList.remove("dragging");
    if (d.grip.hasPointerCapture(d.id)) d.grip.releasePointerCapture(d.id);
  };
  useEffect(() => {
    window.addEventListener("blur", stop);
    return () => {
      stop();
      window.removeEventListener("blur", stop);
    };
  }, [layout.locked, stack]);
  if (layout.locked) return <div aria-hidden className="divider fixed" />;
  const label = upper
    ? "Resize waveforms"
    : stack
      ? "Resize library and waveforms"
      : "Resize library and decks";
  return (
    <div
      className="divider"
      role="separator"
      data-id={upper ? "resize-waves" : "resize-library"}
      aria-label={label}
      aria-orientation="horizontal"
      aria-valuenow={size}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuetext={size + " px " + (stack ? "waveform stack" : "decks")}
      tabIndex={0}
      title={
        stack
          ? "Drag to trade space between waveforms and tracks · Double-click to reset"
          : "Drag to resize · Double-click to reset"
      }
      onPointerDown={(e) => {
        if (e.button !== 0 || drag.current) return;
        const grip = e.currentTarget;
        if (e.isTrusted) grip.setPointerCapture(e.pointerId);
        grip.classList.add("dragging");
        grip.focus({ preventScroll: true });
        drag.current = {
          id: e.pointerId,
          grip,
          start: e.clientY,
          size: actual(grip),
          saved: size,
        };
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (d?.id === e.pointerId && !layout.locked)
          set(d.size + (e.clientY - d.start) / scale());
      }}
      onPointerUp={(e) => {
        if (drag.current?.id === e.pointerId) stop();
      }}
      onPointerCancel={stop}
      onLostPointerCapture={stop}
      onKeyDown={(e) => {
        if (e.key === "Escape" && drag.current) {
          set(drag.current.saved);
          stop();
        } else if (e.key === "Home") set(min);
        else if (e.key === "End") set(max);
        else if (e.key === "ArrowDown" || e.key === "ArrowUp")
          set(
            actual(e.currentTarget) +
              (e.key === "ArrowDown" ? 1 : -1) * (e.shiftKey ? 1 : 12),
          );
        else return;
        e.preventDefault();
        e.stopPropagation();
      }}
      onDoubleClick={() => set(initial[mode][key])}
    >
      <i />
    </div>
  );
}
