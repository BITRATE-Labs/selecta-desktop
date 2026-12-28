import { classicBands } from "./wave-envelope.ts";

export type WatchPicture = (
  id: string,
  show: (bins: Uint8Array) => void,
  retry: () => void,
) => () => void;

// The worklet only returns complete pictures. A new listener can hear the
// track before its overview reaches the browser.
export function radioPicture(
  read: (id: string) => Promise<Uint8Array> | undefined,
): WatchPicture {
  return (id, show, retry) => {
    let open = true;
    void Promise.resolve(read(id)).then(
      (bins) => {
        if (!open) return;
        if (bins?.length) show(bins);
        else retry();
      },
      () => {
        if (open) retry();
      },
    );
    return () => {
      open = false;
    };
  };
}

/** The desktop can send a partial overview and then call us again as the
 * track arrives. Retain the last picture across retries and size changes. */
export function showPicture(
  canvas: HTMLCanvasElement,
  id: string,
  color: string,
  watch: WatchPicture,
) {
  let raw: Uint8Array | undefined;
  let width = 0,
    height = 0,
    timer = 0;
  let cancel: (() => void) | undefined;
  function paint() {
    if (!raw || !width || !height) return;
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (ctx) paintPicture(ctx, raw, color, width, height);
  }
  function retry() {
    window.clearTimeout(timer);
    timer = window.setTimeout(load, 3000);
  }
  function load() {
    cancel?.();
    cancel = watch(
      id,
      (data) => {
        if (data.byteLength < 4) return retry();
        window.clearTimeout(timer);
        if (raw === data) return;
        raw = data;
        paint();
      },
      retry,
    );
  }
  const sizes = new ResizeObserver(([entry]) => {
    const scale = Math.min(2, window.devicePixelRatio || 1);
    width = Math.round(scale * entry.contentRect.width);
    height = Math.round(scale * entry.contentRect.height);
    paint();
  });
  sizes.observe(canvas);
  load();
  return () => {
    cancel?.();
    sizes.disconnect();
    window.clearTimeout(timer);
  };
}

// The same three-band envelope as the decks. The source is never stretched
// or repainted by the clock. Only the played region and tick move.
export function paintPicture(
  ctx: CanvasRenderingContext2D,
  raw: Uint8Array,
  color: string,
  width: number,
  height: number,
) {
  ctx.clearRect(0, 0, width, height);
  const step = Math.floor(raw.length / 4) / width;
  const center = height / 2;
  function stripe(x: number, amplitude: number, tone: string) {
    const size = Math.round(amplitude * (center - 1));
    if (size < 1) return;
    ctx.fillStyle = tone;
    ctx.fillRect(x, Math.floor(center) - size, 1, size * 2);
  }
  for (let x = 0; x < width; x++) {
    const { low, mid, high } = classicBands(
      raw,
      x * step,
      (x + 1) * step,
      1.35,
    );
    stripe(x, high, "#eef7ff");
    stripe(x, mid, color);
    stripe(x, low, "#366397");
  }
}
