import { controlId } from "./room-link";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { roleName, send, type Room, type RoomPointer } from "./api";
import "./pointers.css";

const key = "selecta.roomPointers";
const changed = "selecta-room-pointers";

function usePointers() {
  const saved = () => localStorage.getItem(key) !== "off";
  const [active, set] = useState(saved);
  useEffect(() => {
    const update = () => set(saved());
    window.addEventListener(changed, update);
    return () => window.removeEventListener(changed, update);
  }, []);
  return active;
}

export function PointerToggle() {
  const on = usePointers();
  return (
    <button
      type="button"
      className="roomPointerToggle bare"
      data-id="room-pointers"
      aria-pressed={on}
      aria-label="Show and share room cursors"
      data-hint={
        on
          ? "Hide room cursors and stop sharing yours"
          : "Show and share cursors on the decks, mixer and library"
      }
      onClick={() => {
        localStorage.setItem(key, on ? "off" : "on");
        window.dispatchEvent(new Event(changed));
      }}
    >
      <svg viewBox="0 0 20 20" width="15" height="15" aria-hidden="true">
        <path
          d="M3 2L17 10 10 11 7 17Z"
          fill={on ? "currentColor" : "none"}
          stroke="currentColor"
          strokeWidth="1.6"
        />
        {!on && <path d="M2 18L18 2" stroke="currentColor" strokeWidth="1.4" />}
      </svg>
      Cursors
    </button>
  );
}

type Point = Pick<RoomPointer, "target" | "x" | "y" | "click">;
const leave: Point = { target: 0, x: 0, y: 0, click: false };
const interactive = "[data-midi],[data-point]";
const root = "[data-point]";
const privateControl =
  /^(?:[abcdefgh]\.cue|mix\.(?:blend|phones|mastercue|samplecue))$/;
function code(el: HTMLElement) {
  const token = el.dataset.point || el.dataset.midi;
  if (!token || privateControl.test(token)) return 0;
  return controlId(token);
}
function anchor(target: EventTarget | null) {
  if (
    !(target instanceof Element) ||
    !target.closest(root) ||
    target.closest(
      "dialog,[popover],.headphones,input:not([type=range]),textarea,[contenteditable=true]",
    )
  )
    return;
  return target.closest<HTMLElement>(interactive);
}
function resolve(id: number) {
  for (const node of document.querySelectorAll<HTMLElement>(interactive)) {
    if (
      code(node) === id &&
      anchor(node) === node &&
      node.getClientRects().length
    )
      return node;
  }
}

// Keep at most one in-flight call, one click and the newest movement.
// No pointer packet can invoke the scheduled control queue.
export function sharePointer() {
  let last = 0,
    busy = false,
    inside = false,
    ended = false,
    settle = 0,
    timer = 0;
  let tap: Point | undefined, move: Point | undefined;
  function flush() {
    if (busy || ended || (!tap && !move)) return;
    window.clearTimeout(timer);
    const gap = 40 - (performance.now() - last);
    if (!tap && gap > 0) {
      timer = window.setTimeout(flush, gap);
      return;
    }
    const point = tap || move!;
    if (tap) tap = undefined;
    else move = undefined;
    busy = true;
    last = performance.now();
    void send("pointer", { point })
      .catch(() => {})
      .finally(() => {
        busy = false;
        flush();
      });
  }
  function hide() {
    if (!inside) return;
    inside = false;
    window.clearTimeout(settle);
    move = leave;
    flush();
  }
  const normalize = (n: number) =>
    Math.round(Math.max(0, Math.min(1, n)) * 1000);
  function track(e: PointerEvent) {
    if (!e.isPrimary || (e.type === "pointerdown" && e.button !== 0)) return;
    const node = anchor(e.target);
    const target = node && code(node);
    if (!target || !node) {
      hide();
      return;
    }
    const rect = node.getBoundingClientRect();
    if (!rect.width || !rect.height) {
      hide();
      return;
    }
    inside = true;
    const point = {
      target,
      x: normalize((e.clientX - rect.left) / rect.width),
      y: normalize((e.clientY - rect.top) / rect.height),
      click: e.type === "pointerdown",
    };
    window.clearTimeout(settle);
    if (point.click) {
      tap = point;
      move = undefined;
    } else {
      move = point;
      // A busy control channel may drop the last sample in a burst. Reassert
      // the resting position once, never a click or a periodic heartbeat.
      settle = window.setTimeout(() => {
        if (ended || !inside || move || tap) return;
        move = point;
        flush();
      }, 120);
    }
    flush();
  }
  window.addEventListener("pointermove", track, true);
  window.addEventListener("pointerdown", track, true);
  window.addEventListener("blur", hide);
  document.documentElement.addEventListener("pointerleave", hide);
  return () => {
    ended = true;
    window.clearTimeout(settle);
    window.clearTimeout(timer);
    window.removeEventListener("pointermove", track, true);
    window.removeEventListener("pointerdown", track, true);
    window.removeEventListener("blur", hide);
    document.documentElement.removeEventListener("pointerleave", hide);
    if (inside) void send("pointer", { point: leave }).catch(() => {});
  };
}

const colors = [
  "#86e9cb",
  "#ffae74",
  "#9ccaff",
  "#ccaaff",
  "#ff9fbd",
  "#e3cf78",
];
function FriendPointer({ p, name }: { p: RoomPointer; name: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const state = useRef({
    x: NaN,
    y: NaN,
    pulse: 0,
    node: null as HTMLElement | null,
  });
  useEffect(() => {
    const el = ref.current!;
    const view = state.current;
    let frame = 0;
    let at = performance.now();
    if (!view.node?.isConnected || code(view.node) !== p.target)
      view.node = resolve(p.target) ?? null;
    const dest = view.node;
    if (!dest) {
      el.hidden = true;
      return;
    }
    const rect = dest.getBoundingClientRect();
    if (!rect.width || !rect.height) {
      el.hidden = true;
      return;
    }
    const x = rect.left + (rect.width * p.x) / 1000;
    const y = rect.top + (rect.height * p.y) / 1000;
    const click = p.pulse !== view.pulse;
    view.pulse = p.pulse;
    const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const first = el.hidden || !Number.isFinite(view.x);
    el.hidden = false;
    el.dataset.edge = String(x > innerWidth - 170);
    el.dataset.bottom = String(y > innerHeight - 58);
    const draw = (now: number) => {
      const dt = Math.max(0, now - at);
      at = now;
      const t = reduce || click || first ? 1 : 1 - Math.exp(-dt / 38);
      view.x = t === 1 ? x : view.x + (x - view.x) * t;
      view.y = t === 1 ? y : view.y + (y - view.y) * t;
      el.style.transform = "translate3d(" + view.x + "px," + view.y + "px,0)";
      if (Math.abs(x - view.x) + Math.abs(y - view.y) > 0.35)
        frame = requestAnimationFrame(draw);
    };
    draw(at);
    if (click && !reduce) {
      const ring = el.querySelector("i")!;
      ring.getAnimations().forEach((a) => a.cancel());
      ring.animate(
        [
          { transform: "scale(.25)", opacity: 0.9 },
          { transform: "scale(1.25)", opacity: 0 },
        ],
        { duration: 320, easing: "ease-out" },
      );
    }
    const timeout = window.setTimeout(() => {
      el.hidden = true;
    }, 1650);
    return () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(timeout);
    };
  }, [p.target, p.seq, p.pulse, p.x, p.y]);
  const id = Number(p.role.split("-")[1]) || 1;
  return (
    <div
      className="friendPointer"
      ref={ref}
      aria-hidden="true"
      data-peer={p.role}
      style={{ "--pointer": colors[(id - 1) % colors.length] } as CSSProperties}
    >
      <i />
      <svg width="16" height="21" viewBox="0 0 16 21">
        <path
          d="M1 1L15 12 8 13 4 20Z"
          stroke="#0b1116"
          strokeWidth="1.5"
          strokeLinejoin="round"
          fill="var(--pointer)"
        />
      </svg>
      <bdi>{name}</bdi>
    </div>
  );
}
export function RoomPointers({ room }: { room: Room }) {
  const enabled =
    usePointers() && room.online && (room.group?.network.minor ?? 0) >= 5;
  useEffect(() => (enabled ? sharePointer() : undefined), [enabled, room.role]);
  if (!enabled || !room.group) return null;
  return (
    <>
      {room.group.pointers?.map((p) => (
        <FriendPointer key={p.role} p={p} name={roleName(p.role, room.group)} />
      ))}
    </>
  );
}
