import { controlId } from "./room-link";
import { useEffect, useLayoutEffect, useRef, type CSSProperties } from "react";
import { roleName, send, type Room, type RoomPointer } from "./api";
import "./pointers.css";

import { useSetting, setSetting } from "./settings-store";
function usePointers() {
  return useSetting("room.cursors");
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
        on ? "Stop sharing your cursor" : "Share your cursor with the room"
      }
      onClick={() => setSetting("room.cursors", !on)}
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

type Point = Pick<RoomPointer, "target" | "x" | "y" | "click" | "places">;
type Place = [id: number, x: number, y: number];
const leave: Point = { target: 0, x: 0, y: 0, click: false, places: [] };
const controls = "[data-point],[data-midi],[data-id],[data-agent]";
// Named groups describe space between controls. They are local fallbacks
// only, never control targets, pointer captures or new clickable areas.
const names = controls + ",[data-pointer-group]";
// A page over the decks. The others learn no more than that.
const page = "dialog,.vjDesk";
function code(el: HTMLElement) {
  const { point, midi, id, agent, pointerGroup } = el.dataset;
  // Only these two differ in every deck and library pane by themselves.
  const own = point ?? midi;
  if (own) return controlId(own);
  const area = el.parentElement?.closest<HTMLElement>("[data-point]");
  const key = pointerGroup ? "group:" + pointerGroup : (id ?? agent);
  return controlId((area?.dataset.point ?? "") + "/" + key);
}
const share = (n: number, start: number, size: number) =>
  Math.round(Math.max(0, Math.min(1, (n - start) / size)) * 1000);

// A tall deck centres its capped rows. Use the same occupied span on
// either side so that unused padding cannot pull a gap toward the edge.
function bounds(el: HTMLElement) {
  const r = el.getBoundingClientRect();
  const group = el.dataset.pointerGroup;
  if (group !== "tempo-tools" && group !== "transport") return r;
  let top = r.bottom,
    bottom = r.top;
  for (const child of el.children) {
    const box = child.getBoundingClientRect();
    if (!box.height || !box.width) continue;
    top = Math.min(top, box.top);
    bottom = Math.max(bottom, box.bottom);
  }
  return bottom > top ? new DOMRect(r.left, top, r.width, bottom - top) : r;
}

function pointerPosition(e: MouseEvent) {
  let { clientX, clientY } = e;
  // A held fader or bar keeps the pointer, wherever the hand is.
  const held =
    e instanceof PointerEvent &&
    e.target instanceof Element &&
    e.target.hasPointerCapture(e.pointerId) &&
    e.target.closest<HTMLElement>(controls);
  if (held && !held.dataset.point) {
    const r = held.getBoundingClientRect();
    clientX = Math.max(r.left + 1, Math.min(r.right - 1, clientX));
    clientY = Math.max(r.top + 1, Math.min(r.bottom - 1, clientY));
  }
  return { clientX, clientY };
}

function addArea(
  places: Place[],
  area: string | undefined,
  x: number,
  y: number,
) {
  // The same track in another layout.
  const lane = /^(?:wave|detail|overview)(\d)$/.exec(area ?? "")?.[1];
  if (lane)
    for (const other of ["wave", "detail", "overview", "deck"])
      if (other + lane !== area) places.push([controlId(other + lane), x, y]);
}

function placeControls(
  under: Element[],
  top: Element,
  clientX: number,
  clientY: number,
  point: Point,
) {
  const places: Place[] = [];
  for (const el of under) {
    if (!(el instanceof HTMLElement) || !el.matches(names)) continue;
    const { point: area, midi } = el.dataset;
    // Below a menu only the area counts, not a control it hides.
    if (!area && !el.contains(top)) continue;
    const r = bounds(el);
    if (!r.width || !r.height) continue;
    const x = share(clientX, r.left, r.width);
    const y = share(clientY, r.top, r.height);
    const id = code(el);
    if (!point.target && (area || midi))
      Object.assign(point, { target: id, x, y });
    places.push([id, x, y]);
    addArea(places, area, x, y);
  }
  return places;
}

// What the pointer is in, from the innermost control out to the window.
function place(e: MouseEvent): Point | undefined {
  const point: Point = { ...leave };
  const { clientX, clientY } = pointerPosition(e);
  const under = document.elementsFromPoint(clientX, clientY);
  const top = under[0];
  // A held button sends moves from outside the window too.
  if (!top) return;
  const places = top.closest(page)
    ? []
    : placeControls(under, top, clientX, clientY, point);
  point.places = [
    ...places.slice(0, 7),
    [0, share(clientX, 0, innerWidth), share(clientY, 0, innerHeight)],
  ];
  return point;
}

// Keep at most one in-flight call, one click and the newest movement.
// No pointer packet can invoke the scheduled control queue.
export function sharePointer() {
  let last = 0,
    busy = false,
    ended = false,
    moved = false,
    timer = 0;
  let tap: Point | undefined;
  // The last event, while the pointer is in the window.
  let at: MouseEvent | undefined;
  function flush() {
    window.clearTimeout(timer);
    if (busy || ended || (!tap && !moved && !at)) return;
    // A resting pointer says so twice a second. The room forgets a silent one,
    // and a busy control channel may have dropped its last movement.
    const gap = last + (moved ? 40 : 500) - performance.now();
    if (!tap && gap > 0) {
      timer = window.setTimeout(flush, gap);
      return;
    }
    const point = tap ?? (at && place(at));
    if (!point) at = undefined;
    if (tap) tap = undefined;
    else moved = false;
    busy = true;
    last = performance.now();
    void send("pointer", { point: point ?? leave })
      .catch(() => {})
      .finally(() => {
        busy = false;
        flush();
      });
  }
  function track(e: MouseEvent) {
    const down = e.type === "pointerdown";
    if ((e as PointerEvent).isPrimary === false || (down && e.button)) return;
    at = e;
    moved = !down;
    if (down) {
      tap = place(e);
      if (tap) tap.click = tap.places.length > 1;
    }
    flush();
  }
  function hide(e: MouseEvent) {
    // From one element to the next in a drag, or the end of a track's drag.
    if (!at || e.relatedTarget || !e.isTrusted) return;
    at = undefined;
    moved = true;
    flush();
  }
  // No pointer moves while a playlist or a file is dragged.
  const moves = ["pointermove", "pointerdown", "dragover"] as const;
  const root = document.documentElement;
  for (const type of moves) window.addEventListener(type, track, true);
  // Not pointerleave: a drag that starts and a finger that lifts send that too.
  root.addEventListener("mouseleave", hide);
  root.addEventListener("dragleave", hide);
  return () => {
    ended = true;
    window.clearTimeout(timer);
    for (const type of moves) window.removeEventListener(type, track, true);
    root.removeEventListener("mouseleave", hide);
    root.removeEventListener("dragleave", hide);
    if (at) void send("pointer", { point: leave }).catch(() => {});
  };
}

type Found = { x: number; y: number };
// The place inside a control, if any of the control shows. Scrolled away is
// not here, but the area it is in still is.
function spot(el: HTMLElement, [, x, y]: Place): Found | undefined {
  const r = bounds(el);
  if (!r.width || !r.height) return;
  let { left, top, right, bottom } = r;
  const clip = (by: DOMRect) => {
    left = Math.max(left, by.left);
    top = Math.max(top, by.top);
    right = Math.min(right, by.right);
    bottom = Math.min(bottom, by.bottom);
  };
  clip(new DOMRect(0, 0, innerWidth, innerHeight));
  for (let up = el.parentElement; up; up = up.parentElement)
    if (
      (up.scrollHeight > up.clientHeight || up.scrollWidth > up.clientWidth) &&
      getComputedStyle(up).overflow !== "visible"
    )
      clip(up.getBoundingClientRect());
  if (left >= right || top >= bottom) return;
  return {
    x: Math.max(left, Math.min(right, r.left + (r.width * x) / 1000)),
    y: Math.max(top, Math.min(bottom, r.top + (r.height * y) / 1000)),
  };
}
function find(places: Place[]) {
  const order = new Map(places.map(([id], i) => [id, i]));
  let best = places.length;
  let node: HTMLElement | undefined;
  for (const el of document.querySelectorAll<HTMLElement>(names)) {
    const i = order.get(code(el)) ?? best;
    if (i < best && spot(el, places[i])) {
      best = i;
      node = el;
      if (!i) break;
    }
  }
  return { node, best };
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
  const packet = useRef(p);
  packet.current = p;
  const state = useRef({
    x: NaN,
    y: NaN,
    pulse: 0,
    ids: "",
    looked: 0,
    best: 0,
    node: undefined as HTMLElement | undefined,
  });
  useLayoutEffect(() => {
    const el = ref.current!;
    const view = state.current;
    const p = packet.current;
    const { places } = p;
    let frame = 0;
    let at = performance.now();
    const ids = places.map(([id]) => id).join();
    let to =
      view.ids === ids && view.node?.isConnected && at - view.looked < 450
        ? spot(view.node, places[view.best])
        : undefined;
    if (!to) {
      Object.assign(view, { ids, looked: at }, find(places));
      to = view.node && spot(view.node, places[view.best]);
    }
    // The window comes last, and every app has that.
    const [, x, y] = places[places.length - 1];
    to ??= { x: (innerWidth * x) / 1000, y: (innerHeight * y) / 1000 };
    const first = el.hidden || !Number.isFinite(view.x);
    // With Visuals over the decks, there or here, they point at nothing here.
    // Rest until both are back at the decks.
    const away =
      places.length === 1 || !!document.querySelector(".vjDesk:not([inert])");
    if (away && !first)
      to = {
        x: Math.min(view.x, innerWidth),
        y: Math.min(view.y, innerHeight),
      };
    const goal = to;
    const click = p.pulse !== view.pulse;
    view.pulse = p.pulse;
    const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
    el.hidden = false;
    el.dataset.away = String(away);
    el.dataset.edge = String(goal.x > innerWidth - 170);
    el.dataset.bottom = String(goal.y > innerHeight - 58);
    const draw = (now: number) => {
      const dt = Math.max(0, now - at);
      at = now;
      const t = reduce || click || first ? 1 : 1 - Math.exp(-dt / 38);
      view.x = t === 1 ? goal.x : view.x + (goal.x - view.x) * t;
      view.y = t === 1 ? goal.y : view.y + (goal.y - view.y) * t;
      el.style.transform = "translate3d(" + view.x + "px," + view.y + "px,0)";
      if (Math.abs(goal.x - view.x) + Math.abs(goal.y - view.y) > 0.35)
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
    return () => cancelAnimationFrame(frame);
  }, [p.seq, p.pulse]);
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
  const enabled = usePointers() && room.online;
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
