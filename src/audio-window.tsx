import { useRef } from "react";
import { dragWindow, type AudioWindow, type WindowGrip } from "./visible-audio";
import "./audio-window.css";

type Grab = {
  view: AudioWindow;
  grip: WindowGrip;
  x: number;
  y: number;
  framesPerPixel: number;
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
  onTap?: (at: number) => void;
}) {
  const grab = useRef<Grab | undefined>(undefined);
  return (
    <b
      className="audioWindow"
      data-id="view-box"
      aria-description="Drag to move. Drag up to zoom in, down to zoom out. Pull either edge to resize."
      style={{
        left: (view.start / length) * 100 + "%",
        width: (view.span / length) * 100 + "%",
      }}
      onPointerDown={(e) => {
        if (!e.isPrimary || e.button !== 0) return;
        e.stopPropagation();
        const el = e.currentTarget;
        const rail = el.parentElement!;
        rail.focus({ preventScroll: true });
        el.setPointerCapture(e.pointerId);
        const grip =
          ((e.target as HTMLElement).dataset.grip as WindowGrip) || "body";
        const box = rail.getBoundingClientRect(),
          framesPerPixel = length / box.width;
        const anchor = Math.max(
          0,
          Math.min(
            1,
            ((e.clientX - box.left) * framesPerPixel - view.start) / view.span,
          ),
        );
        grab.current = {
          view,
          grip,
          x: e.clientX,
          y: e.clientY,
          framesPerPixel,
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
        const next = dragWindow(
          g.view,
          length,
          minimum,
          g.grip,
          dx * g.framesPerPixel,
          dy,
          g.anchor,
        );
        if (next.span !== view.span || next.start !== view.start)
          onChange(next);
      }}
      onPointerUp={(e) => {
        const g = grab.current;
        if (
          g?.pointer === e.pointerId &&
          g.grip === "body" &&
          Math.hypot(e.clientX - g.x, e.clientY - g.y) < 2
        )
          onTap?.(g.view.start + g.anchor * g.view.span);
        grab.current = undefined;
      }}
      onLostPointerCapture={() => {
        grab.current = undefined;
      }}
    >
      <i data-grip="left" />
      <i data-grip="right" />
    </b>
  );
}
