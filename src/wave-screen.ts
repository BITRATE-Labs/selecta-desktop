import { waveFrame as current, listenWaves as listen } from "./wave-follow";
import {
  Painter,
  sameDrawing,
  swingsOf,
  type Lane,
  type Bands,
} from "./wave-painter";
import type { Anchor } from "./transport-view";
import { detailOf } from "./wave-envelope";
import type { Drawing } from "./wave-worker";

// One worker owns the scrolling canvases. The fixed whole-track views only
// need a redraw for a different file, zoom, grid, color or window size.
let worker: Worker | undefined,
  disabled = false,
  serial = 0;
const surfaces = new Set<Screen>();
let waiting: ((rows: number[][]) => void) | undefined;
let unsubscribe: (() => void) | undefined;
function post(message: Drawing, transfer: Transferable[] = []) {
  worker?.postMessage(message, transfer);
}
function fallback() {
  disabled = true;
  worker?.terminate();
  worker = undefined;
  unsubscribe?.();
  unsubscribe = undefined;
  for (const surface of surfaces) surface.local();
  waiting?.([]);
  waiting = undefined;
}
function renderer() {
  if (
    !worker &&
    !disabled &&
    typeof OffscreenCanvas !== "undefined" &&
    typeof HTMLCanvasElement.prototype.transferControlToOffscreen === "function"
  ) {
    try {
      worker = new Worker(new URL("./wave-worker.ts", import.meta.url), {
        type: "module",
        name: "Waveforms",
      });
      worker.onerror = fallback;
      worker.onmessage = ({ data }) => {
        if (data.trace) {
          waiting?.(data.trace);
          waiting = undefined;
        }
      };
      unsubscribe = listen((frame) => {
        for (const surface of surfaces) surface.sync(frame);
        post({ op: "tick", frame });
      });
    } catch {
      fallback();
    }
  }
  return worker;
}
export function traceWaves(enabled: boolean) {
  if (!worker) return Promise.resolve([] as number[][]);
  if (enabled) {
    post({ op: "trace", enabled });
    return Promise.resolve([] as number[][]);
  }
  return new Promise<number[][]>((resolve) => {
    waiting = resolve;
    post({ op: "trace", enabled });
    window.setTimeout(() => {
      if (waiting === resolve) {
        waiting = undefined;
        resolve([]);
      }
    }, 1200);
  });
}
export class Screen {
  private n = ++serial;
  private painter?: Painter;
  private stop?: () => void;
  private raf = 0;
  private lane?: Lane;
  private data?: Bands;
  private sentPos?: number;
  constructor(
    private box: HTMLDivElement,
    // Only the overview has a canvas of its own for the markers.
    private marks: HTMLCanvasElement | null,
  ) {
    if (!marks && renderer()) {
      surfaces.add(this);
      try {
        const off = this.canvas().transferControlToOffscreen();
        post({ op: "add", n: this.n, canvas: off }, [off]);
        return;
      } catch {
        fallback();
        return;
      }
    }
    this.local();
  }
  private canvas() {
    const c = document.createElement("canvas");
    this.box.replaceChildren(c);
    return c;
  }
  local() {
    if (this.painter) return;
    this.painter = new Painter(this.canvas(), this.marks ?? undefined);
    if (this.lane) this.painter.setup(this.lane, this.data);
    if (!this.marks) this.stop = listen(() => this.queue());
    this.queue();
  }
  private queue() {
    if (this.raf) return;
    this.raf = requestAnimationFrame((at) => {
      this.raf = 0;
      if (this.painter?.draw(current(), performance.timeOrigin + at)?.moving)
        this.queue();
    });
  }
  set(lane: Lane, bins: Bands) {
    const data = this.data === bins ? undefined : bins;
    const previous = this.lane;
    this.lane = lane;
    this.data = bins;
    if (!data && previous && sameDrawing(previous, lane)) {
      if (previous.pos === lane.pos) return;
      if (!this.painter) return this.sync(current());
      this.painter.move(lane.pos);
      return this.queue();
    }
    if (this.painter) {
      this.painter.setup(lane, data);
      this.queue();
    } else this.publish(lane, data);
  }
  // While atScreen follows this deck, a new snapshot position is only a
  // fallback. Flush it before the first tick that can actually use it.
  sync(frame?: Anchor) {
    const lane = this.lane;
    if (!lane || this.sentPos === lane.pos) return;
    const head = frame?.decks[lane.side];
    if (!lane.fixed && head?.id === lane.id && head.rev === lane.rev) return;
    this.publish(lane);
  }
  private publish(lane: Lane, data?: Bands) {
    this.sentPos = lane.pos;
    post({
      op: "set",
      n: this.n,
      lane,
      data,
      swings: data && swingsOf(data),
      detail: data && detailOf(data),
    });
  }
  close() {
    surfaces.delete(this);
    this.stop?.();
    cancelAnimationFrame(this.raf);
    if (!this.painter) post({ op: "drop", n: this.n });
    this.box.replaceChildren();
    if (!surfaces.size && worker) {
      worker.terminate();
      worker = undefined;
      unsubscribe?.();
      unsubscribe = undefined;
    }
  }
}
