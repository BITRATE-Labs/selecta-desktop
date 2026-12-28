// The webcam layer in a Stage page. Selecta's window opens the camera and
// hands over JPEG pictures: by message to its own monitors, and through
// `camera` on the Stage server to OBS. No page here ever opens a camera.
import { drawMedia } from "./stage-effects.ts";
import { keyed } from "./stage-key.ts";
import type { Zone } from "./stage-layout";
import type { Music } from "./stage-music";

type Ctx = CanvasRenderingContext2D;
type Rect = [number, number, number, number];
type CameraFrame = { canvas: HTMLCanvasElement; number: number };
/** Without a new picture for this long the layer fades out. */
const STALE = 1000,
  FADE = 300;
/** A page that has not painted for this long is hidden, and decodes nothing. */
const SEEN = 5000;
/** The oldest picture a page shows while newer ones wait to be decoded. */
const LATE = 4000;

/** Keeps the newest picture. Decodes one at a time, only while it is drawn. */
export class CameraPicture<B = Blob, I = ImageBitmap> {
  private waiting?: { blob: B };
  private busy = false;
  private off = 0;
  /** When the last picture came, and when the one on show got there. */
  private came = -Infinity;
  private shown = -Infinity;
  private asked = -Infinity;
  private decode: (blob: B) => Promise<I>;
  private show: (image: I) => void;
  private now: () => number;

  constructor(
    decode: (blob: B) => Promise<I>,
    show: (image: I) => void,
    now = () => performance.now(),
  ) {
    this.decode = decode;
    this.show = show;
    this.now = now;
  }

  receive(blob: B | null) {
    const t = this.now();
    if (blob === null) {
      this.off++;
      this.waiting = undefined;
      this.shown = Math.min(this.shown, t - STALE - LATE);
      return;
    }
    this.waiting = { blob };
    this.came = t;
    if (t - this.asked < SEEN) this.next();
  }

  /** How strongly the picture shows now, 0 to 1. */
  read() {
    const t = (this.asked = this.now());
    this.next();
    // A busy page decodes late. That is no reason to hide the DJ, as long as
    // pictures keep coming and the one on show is not old.
    const at = Math.min(this.came, this.shown + LATE);
    return Math.max(0, Math.min(1, 1 - (t - at - STALE) / FADE));
  }

  private next() {
    const job = this.waiting;
    if (this.busy || !job) return;
    this.waiting = undefined;
    this.busy = true;
    const { off } = this;
    void this.decode(job.blob)
      .then((image) => {
        if (off !== this.off) return;
        this.show(image);
        this.shown = this.now();
      })
      .catch(() => {
        /* A damaged picture. The next one comes at once. */
      })
      .finally(() => {
        this.busy = false;
        this.next();
      });
  }
}

/** Where the whole picture goes so that it covers w x h. */
export function cropRect(
  iw: number,
  ih: number,
  w: number,
  h: number,
  { zoom, panX, panY }: Pick<Zone, "zoom" | "panX" | "panY">,
): Rect {
  const k = Math.max(w / iw, h / ih) * zoom;
  return [
    ((w - iw * k) * (1 + panX)) / 2,
    ((h - ih * k) * (1 + panY)) / 2,
    iw * k,
    ih * k,
  ];
}

/** The cut-out, with room for its line and glow inside the layer. */
export function frameBox(
  z: Pick<Zone, "shape" | "border" | "glow">,
  w: number,
  h: number,
  logo?: [number, number],
) {
  const short = Math.min(w, h),
    line = z.border * short,
    margin = z.glow ? 0.1 * short : 0,
    pad = line + margin;
  let bw = w - 2 * pad,
    bh = h - 2 * pad;
  if (z.shape === "round") bw = bh = Math.min(bw, bh);
  if (z.shape === "logo" && logo) {
    const k = Math.min(bw / logo[0], bh / logo[1]);
    [bw, bh] = [logo[0] * k, logo[1] * k];
  }
  return {
    line,
    margin,
    box: [(w - bw) / 2, (h - bh) / 2, bw, bh] as Rect,
  };
}

function sheet(w: number, h: number) {
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.ceil(w));
  canvas.height = Math.max(1, Math.ceil(h));
  return canvas.getContext("2d")!;
}
let frame: (CameraFrame & { ctx: Ctx }) | undefined;
const picture = new CameraPicture(
  (blob: Blob) => createImageBitmap(blob),
  (image) => {
    if (!frame) {
      const ctx = sheet(image.width, image.height);
      frame = { ctx, canvas: ctx.canvas, number: 0 };
    }
    if (frame.canvas.width !== image.width) frame.canvas.width = image.width;
    if (frame.canvas.height !== image.height)
      frame.canvas.height = image.height;
    frame.ctx.drawImage(image, 0, 0);
    frame.number++;
    image.close();
  },
);
export const receiveCamera = (blob: Blob | null) => picture.receive(blob);

// A layout is often made without the camera on, so Preview shows where the
// DJ will be. The live page never draws this.
let standIn: Ctx | undefined;
let sketching = false;
export const sketchCamera = () => void (sketching = true);
function sketch() {
  if (standIn) return standIn.canvas;
  const g = (standIn = sheet(640, 360));
  g.fillStyle = "#18222e";
  g.fillRect(0, 0, 640, 360);
  g.fillStyle = "#3d4f61";
  g.beginPath();
  g.arc(320, 145, 62, 0, 7);
  g.closePath();
  g.moveTo(170, 372);
  g.ellipse(320, 372, 150, 145, 0, Math.PI, 0);
  g.fill();
  return g.canvas;
}

function trace(ctx: Ctx, shape: Zone["shape"], [x, y, w, h]: Rect) {
  ctx.beginPath();
  if (shape === "round")
    ctx.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0, 0, 7);
  else
    ctx.roundRect(
      ...([x, y, w, h] as const),
      shape === "rounded" ? 0.12 * Math.min(w, h) : 0,
    );
}

/** The line and the glow round the shape. They only change with the layout. */
type Trim = { line: HTMLCanvasElement; glow: HTMLCanvasElement };
const trims = new Map<string, Trim>();
function logoSize(logo?: HTMLImageElement): [number, number] | undefined {
  return logo && [logo.width, logo.height];
}

function trim(
  z: Zone,
  w: number,
  h: number,
  scale: number,
  color: string,
  logo?: HTMLImageElement,
) {
  const key = [
    z.shape,
    logo?.src,
    w,
    h,
    scale,
    z.border,
    !!z.glow,
    color,
  ].join();
  let made = trims.get(key);
  if (made) return made;
  const { box, line, margin } = frameBox(z, w, h, logoSize(logo));
  const layer = (paint: (ctx: Ctx) => void) => {
    const ctx = sheet(w * scale, h * scale);
    ctx.scale(scale, scale);
    ctx.fillStyle = ctx.strokeStyle = color;
    paint(ctx);
    return ctx;
  };
  // The shape alone, in one colour, `grow` larger on every side.
  const solid = (grow: number) =>
    layer((ctx) => {
      if (!logo) {
        trace(ctx, z.shape, box);
        ctx.fill();
        ctx.lineJoin = "round";
        ctx.lineWidth = 2 * grow;
        if (grow) ctx.stroke();
        return;
      }
      for (let i = 0; i < (grow ? 24 : 1); i++) {
        const a = (i * Math.PI) / 12;
        ctx.drawImage(
          logo,
          box[0] + grow * Math.cos(a) * (i % 2 ? 1 : 0.6),
          box[1] + grow * Math.sin(a) * (i % 2 ? 1 : 0.6),
          box[2],
          box[3],
        );
      }
      ctx.globalCompositeOperation = "source-in";
      ctx.fillRect(0, 0, w, h);
    }).canvas;
  const inner = solid(0),
    outer = solid(line);
  made = {
    line: layer((ctx) => {
      ctx.drawImage(outer, 0, 0, w, h);
      ctx.globalCompositeOperation = "destination-out";
      ctx.drawImage(inner, 0, 0, w, h);
    }).canvas,
    glow: layer((ctx) => {
      ctx.shadowColor = color;
      for (const size of [0.9, 0.45]) {
        ctx.shadowBlur = margin * size * scale;
        ctx.drawImage(outer, 0, 0, w, h);
      }
      ctx.shadowColor = "transparent";
      ctx.globalCompositeOperation = "destination-out";
      ctx.drawImage(outer, 0, 0, w, h);
    }).canvas,
  };
  // Dragging a corner makes a new size on every step.
  if (trims.size >= 12) trims.delete(trims.keys().next().value!);
  trims.set(key, made);
  return made;
}

/** How much of the camera shows now. Below 1 something belongs under it. */
export const cameraShows = () => picture.read();

function cameraSource(
  live: CameraFrame | false | undefined,
  z: Zone,
  logo: HTMLImageElement | undefined,
) {
  if (!live && !(sketching && z.overlay)) return;
  if (z.shape === "logo" && !logo) return;
  return !live
    ? sketch()
    : (z.key && keyed(live.canvas, live.number, z.key, z.keyStrength)) ||
        live.canvas;
}

function paintCamera(
  to: Ctx,
  z: Zone,
  box: Rect,
  art: HTMLImageElement | undefined,
  source: HTMLCanvasElement,
  music: Music,
  t: number,
) {
  to.save();
  if (!art) {
    trace(to, z.shape, box);
    to.clip();
  }
  to.translate(box[0], box[1]);
  if (z.mirror) {
    to.translate(box[2], 0);
    to.scale(-1, 1);
  }
  drawMedia(
    to,
    source,
    cropRect(source.width, source.height, box[2], box[3], {
      zoom: z.zoom,
      panX: z.mirror ? -z.panX : z.panX,
      panY: z.panY,
    }),
    z,
    music,
    t,
  );
  to.restore();
}

let cut: Ctx | undefined;
function cutLayer(w: number, h: number, scale: number) {
  cut ??= sheet(1, 1);
  const [W, H] = [Math.ceil(w * scale), Math.ceil(h * scale)];
  if (cut.canvas.width !== W) cut.canvas.width = W;
  if (cut.canvas.height !== H) cut.canvas.height = H;
  cut.resetTransform();
  cut.clearRect(0, 0, W, H);
  cut.scale(W / w, H / h);
  return cut;
}

function cameraTrim(
  z: Zone,
  w: number,
  h: number,
  scale: number,
  color: string,
  art: HTMLImageElement | undefined,
) {
  return z.border || z.glow ? trim(z, w, h, scale, color, art) : undefined;
}
export function drawCamera(
  ctx: Ctx,
  z: Zone,
  w: number,
  h: number,
  shows: number,
  color: string,
  logo: HTMLImageElement | undefined,
  music: Music,
  t: number,
  local?: CameraFrame,
) {
  const live = local ?? (shows > 0 && frame);
  const source = cameraSource(live, z, logo);
  if (!source) return;
  const alpha = live ? shows : 1;
  const art = z.shape === "logo" ? logo : undefined;
  const { box } = frameBox(z, w, h, logoSize(art));
  const m = ctx.getTransform();
  const scale = Math.hypot(m.a, m.b) || 1;
  const extra = cameraTrim(z, w, h, scale, color, art);
  if (extra && z.glow) {
    ctx.globalAlpha = alpha * z.glow * (0.4 + 0.6 * music.bass);
    ctx.drawImage(extra.glow, 0, 0, w, h);
  }
  ctx.globalAlpha = alpha;
  if (!art && alpha === 1) paintCamera(ctx, z, box, art, source, music, t);
  else {
    const cut = cutLayer(w, h, scale);
    paintCamera(cut, z, box, art, source, music, t);
    if (art) {
      cut.globalCompositeOperation = "destination-in";
      cut.drawImage(art, ...box);
      cut.globalCompositeOperation = "source-over";
    }
    ctx.drawImage(cut.canvas, 0, 0, w, h);
  }
  if (extra && z.border) ctx.drawImage(extra.line, 0, 0, w, h);
  ctx.globalAlpha = 1;
}

// --- OBS: a worker reads the Stage server, only while the layer is there.
let reader: Worker | undefined;
export function followCamera(wanted: boolean) {
  if (wanted === !!reader) return;
  if (!wanted) {
    reader?.terminate();
    reader = undefined;
    return receiveCamera(null);
  }
  const from = (reader = new Worker(
    new URL("./stage-camera-worker.ts", import.meta.url),
    { type: "module" },
  ));
  from.onmessage = ({ data }: MessageEvent<Blob | null>) => {
    if (from !== reader) return;
    receiveCamera(data);
    from.postMessage("next");
  };
  from.postMessage(new URL("camera", location.href).href);
}
