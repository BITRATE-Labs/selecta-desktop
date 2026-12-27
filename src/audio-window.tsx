import { useRef, type PointerEvent } from "react";
import { windowDrag, type AudioWindow, type WindowGrip } from "./visible-audio";
import "./audio-window.css";

type Grab = {
  view: AudioWindow;
  grip: WindowGrip;
  x: number;
  y: number;
  drag: ReturnType<typeof windowDrag>;
  moved: boolean;
  anchor: number;
  pointer: number;
};
export function Navigator({
  view,
  length,
  minimum,
  onChange,
  onTap,
}: {
  view: AudioWindow;
  length: number;
  minimum: number;
  onChange: (next: AudioWindow) => void;
  onTap?: (at: number, e: PointerEvent, grip: WindowGrip) => void;
}) {
  const grab = useRef<Grab | undefined>(undefined);
  const width = `min(100%, max(44px, ${(view.span / length) * 100}%))`;
  const center = ((view.start + view.span / 2) / length) * 100;
  return (
    <b
      className="audioWindow"
      data-id="view-box"
      aria-description="Drag to move. Drag up to zoom in, down to zoom out. Pull either edge to resize."
      style={{
        left: `clamp(0px, ${center}% - ${width} / 2, 100% - ${width})`,
        width,
      }}
      onPointerDown={(e) => {
        if (!e.isPrimary || e.button !== 0) return;
        e.preventDefault();
        e.stopPropagation();
        const el = e.currentTarget;
        const rail = el.parentElement!;
        rail.focus({ preventScroll: true });
        el.setPointerCapture(e.pointerId);
        // A finger's press is aimed at the nearest handle, also from the middle.
        const under =
          document
            .elementsFromPoint(e.clientX, e.clientY)
            .find((n) => el.contains(n)) ?? e.target;
        const grip =
          ((under as HTMLElement).dataset.grip as WindowGrip) || "body";
        const box = rail.getBoundingClientRect(),
          framesPerPixel = length / box.width;
        // A minimum-size grip still represents exactly the zoomed interval.
        const handle = el.getBoundingClientRect();
        const anchor = Math.max(
          0,
          Math.min(1, (e.clientX - handle.left) / handle.width),
        );
        grab.current = {
          view,
          grip,
          x: e.clientX,
          y: e.clientY,
          drag: windowDrag(view, length, minimum, grip, framesPerPixel, anchor),
          moved: false,
          anchor,
          pointer: e.pointerId,
        };
      }}
      onPointerMove={(e) => {
        const g = grab.current;
        if (!g || g.pointer !== e.pointerId) return;
        e.stopPropagation();
        const dx = e.clientX - g.x,
          dy = e.clientY - g.y;
        // A click may shake a little. It must not slide the window.
        if (!onTap || Math.hypot(dx, dy) >= 4) g.moved = true;
        if (!g.moved) return;
        const next = g.drag(dx, dy);
        if (next.span !== view.span || next.start !== view.start)
          onChange(next);
      }}
      onPointerUp={(e) => {
        const g = grab.current;
        if (g?.pointer === e.pointerId && !g.moved)
          onTap?.(g.view.start + g.anchor * g.view.span, e, g.grip);
        grab.current = undefined;
      }}
      onLostPointerCapture={(e) => {
        if (grab.current?.pointer === e.pointerId) grab.current = undefined;
      }}
    >
      <i data-grip="left" />
      <i data-grip="right" />
    </b>
  );
}
