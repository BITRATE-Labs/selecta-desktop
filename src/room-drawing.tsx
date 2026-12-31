import { memo, useCallback, useLayoutEffect, useRef, useState } from "react";
import { createPortal, flushSync } from "react-dom";
import type { Role, RoomAnnotation, RoomMessage, RoomPointer } from "./api";
import { type Hex, swatchInk } from "./color-value";
import { leave } from "./ink-leaving";
import { annotationPlaces, messageAnchor, wholePixel } from "./pointers";
import { PenStroke, smoothPath, type Point } from "./pen-stroke";
import { sendAnnotation, sendPing } from "./public-rooms";

type Stroke = Extract<RoomAnnotation, { kind: "drawing" }>;
export type DrawingMode = "quick" | "pin" | "ping";
// How long a press waits before it is a message and not a ping.
const holdMs = 350;

// A circle follows the thing it surrounds, even if the other DJ moved
// that deck. Only its center needs to resolve against the desk layout.
function stroke(
  { points, times }: PenStroke,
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
  // Places are rounded to a thousandth of a control. Measure from where they
  // lead, or the stroke would jump by that much when it is let go.
  const from = messageAnchor(places);
  const offset = (v: number, size: number) =>
    Math.max(-5000, Math.min(5000, Math.round((v * 10000) / size)));
  return {
    kind: "drawing",
    places,
    times,
    points: points.map(([px, py]) => [
      offset(px - from.x, innerWidth),
      offset(py - from.y, innerHeight),
    ]),
    ...(pinned && { pinned }),
  };
}

export const Ink = memo(
  function Ink({
    color,
    points,
    who,
    leaves,
    times,
  }: {
    color: Hex;
    points: Point[];
    who: string;
    /** When it starts to leave, on the page's clock. */
    leaves?: number;
    times?: number[];
  }) {
    const svg = useRef<SVGSVGElement>(null);
    const line = points.map(([x, y]): Point => [
      (x * innerWidth) / 10000,
      (y * innerHeight) / 10000,
    ]);
    const path = smoothPath(line);
    // Keep the fading layer as small as the mark. Six full-screen layers
    // are expensive on a high-resolution desk, even for a tiny arrow.
    // The browser moves a box to whole screen pixels, so give it whole ones.
    const reach = (axis: 0 | 1) =>
      wholePixel(Math.max(1, ...line.map((p) => Math.abs(p[axis]))));
    const w = reach(0);
    const h = reach(1);
    const going = useRef({ line, times });
    going.current = { line, times };
    useLayoutEffect(() => {
      const { line, times } = going.current;
      if (leaves !== undefined && times)
        return leave(svg.current!, line, times, leaves - performance.now());
    }, [leaves, path, color]);
    return (
      <svg
        ref={svg}
        className="sharedInk"
        aria-label={"Drawing by " + who}
        role="img"
        viewBox={[-w, -h, 2 * w, 2 * h].join(" ")}
        style={{
          width: (200 * w) / innerWidth + "vw",
          height: (200 * h) / innerHeight + "vh",
          left: (-100 * w) / innerWidth + "vw",
          top: (-100 * h) / innerHeight + "vh",
        }}
        preserveAspectRatio="none"
      >
        <path stroke={swatchInk(color)} d={path} />
        <path stroke={color} d={path} />
      </svg>
    );
  },
  (a, b) =>
    a.who === b.who &&
    a.color === b.color &&
    a.leaves === b.leaves &&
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

export function acceptsPen(target: Element) {
  return (
    !!target.closest("main[data-decks]") &&
    !target.closest(
      "dialog, [popover], [contenteditable], input:not([type=range]), textarea, select, [inert], .vjDesk, .cloudLibrary, .trackDestination, .chatDock",
    ) &&
    !document.querySelector("dialog[open], [popover]:popover-open")
  );
}

// Let the library claim a real Alt-drag for a paused load.
function hasAltDrag(target: Element) {
  return (
    target.closest(".playlistItem") ||
    (target.closest('[draggable="true"]') &&
      !target.closest('button, input, a, [role="button"]'))
  );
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
  alone,
  compose,
}: {
  color: Hex;
  me: Role;
  marks?: RoomMessage[];
  visible: boolean;
  armed: DrawingMode | null;
  arm: (value: DrawingMode | null) => void;
  canPin: boolean;
  /** Outside a room a press only pings. */
  alone?: boolean;
  compose: (places: RoomPointer["places"]) => void;
}) {
  const surface = useRef<HTMLDivElement>(null);
  const { pending, commit } = useLocalInk(marks, me);
  useLayoutEffect(() => {
    const paper = surface.current!;
    const pinging = alone || armed === "ping";
    const lines = paper.querySelectorAll(":scope > svg > path");
    let altHeld = false;
    let pointer: number | undefined;
    let tap: Point | undefined;
    let pinned = false;
    let pen = new PenStroke();
    let frame = 0;
    const paint = () => {
      frame = 0;
      const path = smoothPath(pen.points);
      lines.forEach((l) => l.setAttribute("d", path));
    };
    const move = (e: PointerEvent) => {
      if (pointer !== e.pointerId || (pinging && pen.length)) return;
      // One event a frame carries every position the mouse reported since.
      const every = e.getCoalescedEvents();
      for (const { clientX, clientY, timeStamp } of every.length
        ? every
        : [e]) {
        const x = Math.max(0, Math.min(innerWidth - 1, clientX));
        const y = Math.max(0, Math.min(innerHeight - 1, clientY));
        // A small hand movement while clicking still opens the message field.
        const [first] = pen.length === 1 ? pen.points : [];
        if (first && Math.hypot(x - first[0], y - first[1]) < 5) continue;
        pen.add(x, y, timeStamp);
      }
      if (pen.length > 1) release();
      if (!frame) frame = requestAnimationFrame(paint);
    };
    const pointAt = ([x, y]: Point, point = compose) => {
      const places = annotationPlaces(x, y, paper);
      if (places) point(places);
    };
    let hold = 0;
    let pressed = 0;
    const release = () => {
      window.clearTimeout(hold);
      delete paper.dataset.holding;
    };
    const holdAt = (point: Point, e: PointerEvent) => {
      pressed = e.timeStamp;
      if (alone) return;
      paper.style.setProperty("--hold-x", point[0] + "px");
      paper.style.setProperty("--hold-y", point[1] + "px");
      paper.dataset.holding = "";
      hold = window.setTimeout(() => {
        clear();
        pointAt(point);
      }, holdMs);
    };
    // A busy page can hear of the release before its own timer.
    const pointing = (e: MouseEvent) =>
      alone || e.timeStamp - pressed < holdMs ? sendPing : compose;
    const forgetTap = () => {
      if (tap) release();
      tap = undefined;
    };
    // A library row may be about to move instead.
    const drift = (e: PointerEvent) => {
      if (tap && Math.hypot(e.clientX - tap[0], e.clientY - tap[1]) >= 5)
        forgetTap();
    };
    const click = (e: MouseEvent) => {
      if (!tap || !e.isTrusted || !e.detail) return;
      const point = tap;
      forgetTap();
      if (Math.hypot(e.clientX - point[0], e.clientY - point[1]) >= 5) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      pointAt(point, pointing(e));
    };
    const start = (e: PointerEvent) => {
      forgetTap();
      // The middle button scrolls a track list.
      if (
        e.button === 1 &&
        !armed &&
        pointer == null &&
        e.target instanceof Element &&
        acceptsPen(e.target) &&
        !e.target.closest(".crate")
      ) {
        e.preventDefault();
        e.stopImmediatePropagation();
        pointAt([e.clientX, e.clientY], sendPing);
        return;
      }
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

        if (!acceptsPen(target)) return;
        if (!e.shiftKey && hasAltDrag(target)) {
          tap = [e.clientX, e.clientY];
          holdAt(tap, e);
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
      if (!armed && !pinned) holdAt(pen.points[0], e);
    };
    const clear = () => {
      forgetTap();
      release();
      const id = pointer;
      pointer = undefined;
      if (id != null && paper.hasPointerCapture(id))
        paper.releasePointerCapture(id);
      delete paper.dataset.drawing;
      cancelAnimationFrame(frame);
      pen = new PenStroke();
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
        if (pinging || (!armed && !pinned && pen.length === 1)) {
          pointAt(pen.points[0], armed ? sendPing : pointing(e));
        } else {
          const message = stroke(pen, paper, pinned);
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
    window.addEventListener("pointermove", drift, options);
    window.addEventListener("dragstart", forgetTap, options);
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
  }, [armed, arm, canPin, alone, compose, commit]);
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
        <path stroke={swatchInk(color)} />
        <path stroke={color} />
      </svg>
      <i className="penHold" aria-hidden="true" />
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
            : armed === "ping"
              ? "Click to ping"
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
