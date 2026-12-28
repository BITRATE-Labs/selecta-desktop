import { parseLayout, type Zone } from "./stage-layout.ts";
import { frameKey } from "./stage-frame.ts";
import type { Music } from "./stage-music";

import type { VisualProgress } from "./stage-live-adapter";

// A quick return to the current Take cancels a pending load without
// starting another one. Clear its indicator immediately in that case.
export async function withProgress<T>(
  signal: AbortSignal,
  load: (progress: (done: number, total: number) => void) => Promise<T>,
  update: (progress?: VisualProgress) => void,
) {
  signal.throwIfAborted();
  const clear = () => update();
  signal.addEventListener("abort", clear, { once: true });
  try {
    return await load((done, total) => {
      if (!signal.aborted) update({ done, total });
    });
  } finally {
    signal.removeEventListener("abort", clear);
    if (!signal.aborted) clear();
  }
}

export type Show = { revision: number; layout: unknown; fadeMs: number };
type Slot = { revision: number; controller: AbortController };

// Each slot owns its decoders until superseded, rejected or faded out.
export class LiveProgram<T> {
  private loading?: Slot;
  private active?: Slot;
  private previous?: Slot;
  private start = 0;
  private duration = 0;
  private prepare: (layout: unknown, signal: AbortSignal) => Promise<T>;
  private now: () => number;
  current?: T;
  outgoing?: T;

  constructor(
    prepare: LiveProgram<T>["prepare"],
    now = () => performance.now(),
  ) {
    this.prepare = prepare;
    this.now = now;
  }

  async take(show: Show) {
    if (show.revision === this.loading?.revision) return;
    this.loading?.controller.abort();
    this.loading = undefined;
    if (show.revision === this.active?.revision) return;
    const slot = { revision: show.revision, controller: new AbortController() };
    this.loading = slot;
    try {
      const ready = await this.prepare(show.layout, slot.controller.signal);
      if (this.loading !== slot) return;
      this.previous?.controller.abort();
      this.previous = this.active;
      this.outgoing = this.current;
      this.current = ready;
      this.active = slot;
      this.start = this.now();
      this.duration = show.fadeMs;
      this.mix();
      return true;
    } catch (e) {
      if (this.loading !== slot) return;
      slot.controller.abort();
      throw e;
    } finally {
      if (this.loading === slot) this.loading = undefined;
    }
  }

  /** The Take on screen, or 0. */
  get revision() {
    return this.active?.revision ?? 0;
  }

  get outgoingRevision() {
    return this.previous?.revision;
  }

  finishFade() {
    this.previous?.controller.abort();
    this.previous = this.outgoing = undefined;
  }

  mix() {
    if (!this.previous) return 1;
    const elapsed = this.now() - this.start;
    if (elapsed < this.duration) return elapsed / this.duration;
    this.finishFade();
    return 1;
  }

  clear() {
    this.loading?.controller.abort();
    this.previous?.controller.abort();
    this.active?.controller.abort();
    this.loading = this.active = this.previous = undefined;
    this.current = this.outgoing = undefined;
  }
}

// A loop seek can briefly leave a playing video without a drawable frame.
// Both halves of a ribbon must sample the same picture during that interval.
type Picture = {
  ctx: CanvasRenderingContext2D;
  paint: number;
  decoded: number;
};
const pictures = new WeakMap<HTMLVideoElement, Picture>();

export function copiedFrame(video: HTMLVideoElement) {
  return pictures.get(video)?.decoded;
}

export function clipFrame(video: HTMLVideoElement, paint: number) {
  const last = pictures.get(video);
  const held = last?.ctx.canvas;
  if (last?.paint === paint) return held;
  if (last) last.paint = paint;
  const { videoWidth: w, videoHeight: h } = video;
  if (video.seeking || video.readyState < 2 || !w || !h) return held;
  const decoded = frameKey(video);
  if (
    last &&
    last.decoded === decoded &&
    held?.width === w &&
    held.height === h
  )
    return held;
  let ctx = last?.ctx;
  if (!ctx || held?.width !== w || held.height !== h) {
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const next = canvas.getContext("2d");
    if (!next) return held;
    next.globalCompositeOperation = "copy";
    ctx = next;
  }
  try {
    ctx.drawImage(video, 0, 0, w, h);
  } catch (error) {
    if (error instanceof DOMException && error.name === "InvalidStateError")
      return held;
    throw error;
  }
  pictures.set(video, { ctx, paint, decoded });
  return ctx.canvas;
}

function masksFor(zones: Zone[]) {
  const masks = zones
    .filter((z) => z.mask)
    .map((z) => ({
      content: z.mask.endsWith(".webm") ? "clip" : "image",
      src: z.mask,
    }));
  for (const z of zones)
    if (z.content === "webcam" && z.shape === "logo")
      masks.push({ content: "image", src: z.src });
  return masks;
}

function loadImage(
  src: string,
  url: string,
  images: Map<string, HTMLImageElement>,
  signal: AbortSignal,
) {
  const img = new Image();
  images.set(src, img);
  signal.addEventListener("abort", () => img.removeAttribute("src"), {
    once: true,
  });
  img.src = url;
  return img.decode().catch(() => {
    throw Error("Cannot load " + src);
  });
}

function loadVideo(
  src: string,
  url: string,
  videos: Map<string, HTMLVideoElement>,
  signal: AbortSignal,
) {
  const video = document.createElement("video");
  videos.set(src, video);
  video.muted = video.loop = video.playsInline = true;
  signal.addEventListener(
    "abort",
    () => {
      const picture = pictures.get(video);
      if (picture) {
        picture.ctx.canvas.width = 0;
        pictures.delete(video);
      }
      video.pause();
      video.removeAttribute("src");
      video.load();
    },
    { once: true },
  );
  video.src = url;
  return video
    .play()
    .then(() => {
      if (signal.aborted || !clipFrame(video, -1)) throw Error();
    })
    .catch(() => {
      throw Error("Cannot play " + src);
    });
}

export async function prepareScene(
  raw: unknown,
  signal: AbortSignal,
  calibration = false,
  local?: (name: string, signal: AbortSignal) => Promise<string>,
  progress?: (done: number, total: number) => void,
) {
  const layout = parseLayout(raw);
  const images = new Map<string, HTMLImageElement>();
  const videos = new Map<string, HTMLVideoElement>();
  const loads: Promise<void>[] = [];
  // Keep hidden layers in the layout for editing and paired surface geometry.
  // Their footage, masks and shaders need no decoder or GPU pass.
  const zones = calibration ? [] : layout.zones.filter((z) => !z.bypassed);
  if (local && zones.some((z) => z.content === "chrome"))
    throw Error("This 3D logo layer needs the desktop app.");
  const masks = masksFor(zones);
  const chrome = zones.some((z) => z.content === "chrome")
    ? await import("./stage-brand").then((m) => m.loadChrome())
    : undefined;
  const shaders = new Set(
    zones.filter((z) => z.content === "shader").map((z) => z.scene),
  );
  if (shaders.size) {
    const { checkShaders } = await import("./shader/stage");
    loads.push(checkShaders(shaders, signal, progress));
  }
  // Reserve each decoder before awaiting a browser object URL. A ribbon or
  // repeated mask may reference the same file several times in one scene.
  const requested = new Set<string>();
  async function load(content: "clip" | "image", src: string) {
    signal.throwIfAborted();
    const url = local
      ? await local(src, signal)
      : (content === "clip" ? "media/" : "image/") + encodeURIComponent(src);
    signal.throwIfAborted();
    return content === "clip"
      ? loadVideo(src, url, videos, signal)
      : loadImage(src, url, images, signal);
  }
  for (const { content, src } of [...zones, ...masks]) {
    if (content !== "image" && content !== "clip") continue;
    const key = content + "/" + src;
    if (requested.has(key)) continue;
    requested.add(key);
    loads.push(load(content, src));
  }
  if (loads.length) {
    let timeout: number | undefined;
    try {
      await Promise.race([
        Promise.all(loads),
        new Promise<never>((_, reject) => {
          timeout = window.setTimeout(
            () => reject(Error("Stage media timed out.")),
            15000,
          );
        }),
      ]);
    } finally {
      clearTimeout(timeout);
    }
  }
  let visible = true;
  let attempt = 0;
  let failed = false;
  return {
    layout,
    chrome,
    // A private preview remains mounted offscreen for phrase cues. Keep its
    // first decoded picture but don't decode a second movie behind Program.
    show(on: boolean) {
      if (visible === on || signal.aborted) return;
      visible = on;
      const play = ++attempt;
      for (const video of videos.values()) {
        if (!on) video.pause();
        else
          void video.play().catch(() => {
            if (attempt === play && !signal.aborted) failed = true;
          });
      }
    },
    image: (src: string) => images.get(src),
    clip: (src: string) => {
      const video = videos.get(src)!;
      if (local && (failed || video.error))
        throw Error("The video stopped decoding.");
      return video;
    },
  };
}

function hasGrid(
  lead: Music["decks"][number] | undefined,
  v: Music["decks"][number]["v"],
  bpm: number,
) {
  return !!(
    lead?.on &&
    v?.id &&
    Number.isFinite(v.grid) &&
    Number.isFinite(v.beat) &&
    v.beat > 0 &&
    Number.isFinite(bpm) &&
    bpm > 0
  );
}

export function clockFor(m: Music, fresh: boolean) {
  const lead = m.decks[m.lead];
  const v = lead?.v;
  const bpm = v?.bpm ?? 0;
  const gridValid = hasGrid(lead, v, bpm);
  const advancing = !!(fresh && lead?.advance > 0);
  return {
    deckId: v ? [m.lead, v.id, v.rev].join(":") : "",
    gridValid,
    advancing,
    beat: lead?.beats ?? 0,
    p64: lead?.p64 ?? 0,
    bpm,
    energy: m.energy,
    build: m.tension,
    drop: m.release,
    playing: !!(advancing && gridValid && m.playing && v?.playing),
  };
}

export function ringMedia(zone: Zone, zones: Zone[]): Zone[] {
  if (
    (zone.id !== "ring-a" && zone.id !== "ring-b") ||
    (zone.content !== "image" && zone.content !== "clip") ||
    !zone.src
  )
    return [];
  const other = zones.find(
    (z) => z.id === (zone.id === "ring-a" ? "ring-b" : "ring-a"),
  );
  if (!other || other.content !== zone.content || other.src !== zone.src)
    return [];
  return zone.id === "ring-a" ? [zone, other] : [other, zone];
}

// Fit the whole ribbon once, then let each zone's existing UV transform and
// clip expose its section. Express both widths at this tile's logical height.
export function mediaRect(
  zone: Zone,
  zones: Zone[],
  iw: number,
  ih: number,
): [number, number, number, number] {
  const h = zone.lh - zone.inset * 2;
  const pair = ringMedia(zone, zones);
  const width = (z: Zone) => ((z.lw - 2 * z.inset) * h) / (z.lh - 2 * z.inset);
  const w = pair.length ? width(pair[0]) + width(pair[1]) : width(zone);
  const offset = zone === pair[1] ? width(pair[0]) : 0;
  const fit = pair.length || zone.content === "clip" ? Math.max : Math.min;
  const k = fit(w / iw, h / ih);
  return [(w - iw * k) / 2 - offset, (h - ih * k) / 2, iw * k, ih * k];
}
