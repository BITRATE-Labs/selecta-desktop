import { now, type Anchor } from "./transport-view";
import { keepSwings, Painter, type Lane, type Bands } from "./wave-painter";

export type Drawing =
  | { op: "add"; n: number; canvas: OffscreenCanvas }
  | {
      op: "set";
      n: number;
      lane: Lane;
      data?: Bands;
      swings?: Bands;
      detail?: Bands;
    }
  | { op: "drop"; n: number }
  | { op: "tick"; frame?: Anchor }
  | { op: "trace"; enabled: boolean };
const views = new Map<number, Painter>();
let frame: Anchor | undefined;
let scheduled = false;
let trace: number[][] | undefined;
let painted = -Infinity;
function schedule() {
  if (scheduled || !views.size) return;
  scheduled = true;
  requestAnimationFrame(paint);
}
function paint(at: number) {
  scheduled = false;
  // A 240 Hz screen gets every second frame. Up to 200 Hz each one is painted.
  if (at - painted < 4.9) return schedule();
  painted = at;
  const t = performance.timeOrigin + at;
  const start = now();
  let moving = false,
    count = 0,
    position = -1;
  for (const view of views.values()) {
    const r = view.draw(frame, t);
    if (!r) continue;
    moving ||= r.moving;
    if (r.painted) count++;
    if (r.side === 0) position = r.p;
  }
  if (trace && trace.length < 24000)
    trace.push([t, count, position, now() - start, frame?.at ?? -1]);
  if (moving) schedule();
}
self.onmessage = ({ data: m }: MessageEvent<Drawing>) => {
  switch (m.op) {
    case "add":
      views.set(m.n, new Painter(m.canvas));
      break;
    case "drop":
      views.delete(m.n);
      break;
    case "set":
      if (m.data) keepSwings(m.data, m.swings, m.detail);
      views.get(m.n)?.setup(m.lane, m.data);
      painted = -Infinity;
      break;
    case "tick":
      frame = m.frame;
      break;
    case "trace":
      if (!m.enabled) self.postMessage({ trace: trace ?? [] });
      trace = m.enabled ? [] : undefined;
      break;
  }
  schedule();
};
