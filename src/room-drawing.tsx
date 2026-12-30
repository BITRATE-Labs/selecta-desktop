import { memo, useCallback, useLayoutEffect, useRef, useState } from "react";
import { createPortal, flushSync } from "react-dom";
import type { Role, RoomAnnotation, RoomMessage, RoomPointer } from "./api";
import { type Hex, swatchInk } from "./color-value";
import { annotationPlaces, messageAnchor } from "./pointers";
import { sendAnnotation } from "./public-rooms";

type Point = [number, number];
type Stroke = Extract<RoomAnnotation, { kind: "drawing" }>;
export type DrawingMode = "quick" | "pin";

// A circle follows the thing it surrounds, even if the other DJ moved
// that deck. Only its center needs to resolve against the desk layout.
function stroke(
  points: Point[],
  paper: HTMLElement,
  pinned: boolean,
): Stroke | undefined {
  if (points.length < 2) return;
  const xs = points.map(([x]) => x);
  const ys = points.map(([, y]) => y);
  const x = (Math.min(...xs) + Math.max(...xs)) / 2;
  const y = (Math.min(...ys) + Math.max(...ys)) / 2;
  const places = annotationPlaces(x, y, paper);
  if (!places) return;
  const count = Math.min(64, points.length);
  const offsets: Point[] = [];
  for (let i = 0; i < count; i++) {
    const [px, py] =
      points[Math.round((i * (points.length - 1)) / (count - 1))];
    offsets.push([
      Math.round(((px - x) * 10000) / innerWidth),
      Math.round(((py - y) * 10000) / innerHeight),
    ]);
  }
  return {
    kind: "drawing",
    places,
    points: offsets,
    ...(pinned && { pinned }),
  };
}

function line(points: Point[]) {
  return points.map(([x, y]) => x + "," + y).join(" ");
}

export const Ink = memo(
  function Ink({
    color,
    points,
    who,
  }: {
    color: Hex;
    points: Point[];
    who: string;
  }) {
    const path = line(points);
    // Keep the fading layer as small as the mark. Six full-screen layers
    // are expensive on a high-resolution desk, even for a tiny arrow.
    const w = Math.max(1, ...points.map(([x]) => Math.abs(x)));
    const h = Math.max(1, ...points.map(([, y]) => Math.abs(y)));
    return (
      <svg
        className="sharedInk"
        aria-label={"Drawing by " + who}
        role="img"
        viewBox={[-w, -h, 2 * w, 2 * h].join(" ")}
        style={{
          width: w / 50 + "vw",
          height: h / 50 + "vh",
          left: -w / 100 + "vw",
          top: -h / 100 + "vh",
        }}
        preserveAspectRatio="none"
      >
        <polyline stroke={swatchInk(color)} points={path} />
        <polyline stroke={color} points={path} />
      </svg>
    );
  },
  (a, b) =>
    a.who === b.who &&
    a.color === b.color &&
    a.points.length === b.points.length &&
    a.points.every(([x, y], i) => x === b.points[i][0] && y === b.points[i][1]),
);

type LocalStroke = {
  id: number;
  message: Stroke;
  x: number;
  y: number;
  expires: number;
};
const fingerprint = (m: Stroke) =>
  JSON.stringify([!!m.pinned, m.places, m.points]);

// Bridge the round trip with the final, simplified path. Match only newly
// arrived strokes by this DJ. Repeating the same shape is a separate stroke.
function useLocalInk(marks: RoomMessage[] | undefined, me: Role) {
  const [pending, set] = useState<LocalStroke[]>([]);
  const serial = useRef(0);
  const seen = useRef(0);
  useLayoutEffect(() => {
    const next = marks?.at(-1)?.id ?? 0;
    const prior = seen.current;
    seen.current = next;
    if (!pending.length || next <= prior) return;
    const echoes = marks?.filter(
      (m) => m.id > prior && m.role === me && m.message.kind === "drawing",
    );
    if (!echoes?.length) return;
    const retained = pending.slice();
    for (const echo of echoes) {
      if (echo.message.kind !== "drawing") continue;
      const shape = fingerprint(echo.message);
      const index = retained.findIndex((p) => fingerprint(p.message) === shape);
      if (index >= 0) retained.splice(index, 1);
    }
    if (retained.length !== pending.length) set(retained);
  }, [marks, me, pending]);
  const expiry = pending[0]?.expires;
  useLayoutEffect(() => {
    if (expiry === undefined) return;
    const timer = window.setTimeout(
      () => set((current) => current.filter((p) => p.expires > expiry)),
      Math.max(0, expiry - performance.now()),
    );
    return () => window.clearTimeout(timer);
  }, [expiry]);
  const commit = useCallback((message: Stroke) => {
    const id = ++serial.current;
    const { x, y } = messageAnchor(message.places);
    const item = { id, message, x, y, expires: performance.now() + 1800 };
    flushSync(() => set((list) => [...list.slice(-7), item]));
    void sendAnnotation(message).then((ok) => {
      if (!ok) set((list) => list.filter((p) => p.id !== id));
    });
  }, []);
  return { pending, commit };
}

// Capture the stroke on the paper, even if Alt is released over a transport
// button. A track drag stays with the library unless it's just a click.
export const RoomPen = memo(function RoomPen({
  color,
  me,
  marks,
  visible,
  armed,
  arm,
  canPin,
  compose,
}: {
  color: Hex;
  me: Role;
  marks?: RoomMessage[];
  visible: boolean;
  armed: DrawingMode | null;
  arm: (value: DrawingMode | null) => void;
  canPin: boolean;
  compose: (places: RoomPointer["places"]) => void;
}) {
  const surface = useRef<HTMLDivElement>(null);
  const { pending, commit } = useLocalInk(marks, me);
  useLayoutEffect(() => {
    const paper = surface.current!;
    const lines = paper.querySelectorAll(":scope > svg > polyline");
    let altHeld = false;
    let pointer: number | undefined;
    let tap: Point | undefined;
    let pinned = false;
    let points: Point[] = [];
    let frame = 0;
    const paint = () => {
      frame = 0;
      const path = line(points);
      lines.forEach((l) => l.setAttribute("points", path));
    };
    const move = (e: PointerEvent) => {
      if (pointer !== e.pointerId) return;
      const x = Math.max(0, Math.min(innerWidth - 1, e.clientX));
      const y = Math.max(0, Math.min(innerHeight - 1, e.clientY));
      const last = points.at(-1);
      // A small hand movement while clicking still opens the message field.
      if (
        last &&
        Math.hypot(x - last[0], y - last[1]) < (points.length === 1 ? 5 : 3)
      )
        return;
      if (points.length >= 512) points = points.filter((_, i) => i % 2 === 0);
      points.push([x, y]);
      if (!frame) frame = requestAnimationFrame(paint);
    };
    const writeAt = ([x, y]: Point) => {
      const places = annotationPlaces(x, y, paper);
      if (places) compose(places);
    };
    const forgetTap = () => {
      tap = undefined;
    };
    const click = (e: MouseEvent) => {
      if (!tap || !e.isTrusted || !e.detail) return;
      const point = tap;
      forgetTap();
      if (Math.hypot(e.clientX - point[0], e.clientY - point[1]) >= 5) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      writeAt(point);
    };
    const start = (e: PointerEvent) => {
      forgetTap();
      if (
        pointer != null ||
        !e.isPrimary ||
        !e.isTrusted ||
        e.button !== 0 ||
        e.buttons !== 1 ||
        e.defaultPrevented
      )
        return;
      const target = e.target;
      if (!(target instanceof Element)) return;
      if (armed) {
        if (target !== paper) return;
      } else {
        if (
          (!e.altKey && !altHeld) ||
          e.metaKey ||
          (e.shiftKey && !canPin) ||
          e.ctrlKey
        )
          return;
        if (
          !target.closest("main[data-decks]") ||
          target.closest(
            "dialog, [popover], [contenteditable], input:not([type=range]), textarea, select, [inert], .vjDesk, .cloudLibrary, .trackDestination, .chatDock",
          ) ||
          document.querySelector("dialog[open], [popover]:popover-open")
        )
          return;
        // Alt-drag loads a track paused. Let the existing drag handler
        // decide when a real drag starts, and claim only the plain click.
        if (
          !e.shiftKey &&
          (target.closest(".playlistItem") ||
            (target.closest('[draggable="true"]') &&
              !target.closest('button, input, a, [role="button"]')))
        ) {
          tap = [e.clientX, e.clientY];
          return;
        }
      }
      e.preventDefault();
      e.stopImmediatePropagation();
      pointer = e.pointerId;
      pinned = armed ? armed === "pin" : e.shiftKey;
      paper.dataset.drawing = "";
      paper.setPointerCapture(pointer);
      move(e);
    };
    const clear = () => {
      forgetTap();
      const id = pointer;
      pointer = undefined;
      if (id != null && paper.hasPointerCapture(id))
        paper.releasePointerCapture(id);
      delete paper.dataset.drawing;
      cancelAnimationFrame(frame);
      points = [];
      paint();
    };
    const cancel = () => {
      clear();
      if (armed) arm(null);
    };
    const end = (e: PointerEvent) => {
      if (pointer !== e.pointerId) return;
      if (e.type === "pointerup") {
        move(e);
        if (!armed && !pinned && points.length === 1) {
          writeAt(points[0]);
        } else {
          const message = stroke(points, paper, pinned);
          if (message) commit(message);
        }
      }
      cancel();
    };
    const escape = (e: KeyboardEvent) => {
      if (e.code === "AltLeft" && !e.ctrlKey && !e.metaKey) altHeld = true;
      if (e.key !== "Escape" || (!armed && pointer == null && !tap)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      cancel();
    };
    const outside = new AbortController();
    const options = { signal: outside.signal, capture: true };
    window.addEventListener("pointerdown", start, options);
    window.addEventListener("click", click, options);
    window.addEventListener("dragend", forgetTap, options);
    window.addEventListener("pointercancel", forgetTap, options);
    window.addEventListener("keydown", escape, options);
    window.addEventListener(
      "keyup",
      (e) => {
        if (e.code === "AltLeft") altHeld = false;
      },
      options,
    );
    // Focusing the track on press blurs the previous control. Only leaving
    // the whole window should cancel the pending Alt-click.
    window.addEventListener(
      "blur",
      () => {
        altHeld = false;
        cancel();
      },
      { signal: outside.signal },
    );
    window.addEventListener("resize", cancel, options);
    paper.addEventListener("pointermove", move, options);
    paper.addEventListener("pointerup", end, options);
    paper.addEventListener("pointercancel", end, options);
    paper.addEventListener("lostpointercapture", end, options);
    return () => {
      outside.abort();
      clear();
    };
  }, [armed, arm, canPin, compose, commit]);
  return createPortal(
    <div
      ref={surface}
      className="roomPen"
      data-armed={armed || undefined}
      data-agent-secret
      onClick={(e) => e.stopPropagation()}
      onContextMenu={(e) => {
        e.preventDefault();
        arm(null);
      }}
    >
      <svg aria-hidden="true">
        <polyline stroke={swatchInk(color)} />
        <polyline stroke={color} />
      </svg>
      {visible &&
        pending.map(({ id, message, x, y }) => (
          <div
            key={id}
            aria-hidden="true"
            className="pendingInk"
            style={{ left: x, top: y }}
          >
            <Ink color={color} who="you" points={message.points} />
          </div>
        ))}
      {armed && (
        <div className="pinPrompt" role="status">
          {armed === "pin"
            ? "Draw a mark that stays until cleared"
            : "Draw on the desk for the other DJs"}
          <button type="button" onClick={() => arm(null)}>
            Cancel <kbd>Esc</kbd>
          </button>
        </div>
      )}
    </div>,
    document.body,
  );
});
