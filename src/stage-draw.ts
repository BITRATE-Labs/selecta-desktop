// Draws stage zones onto one 2D canvas. Everything here must survive a
// 720p stream: near-white on near-black for anything read, colour only on
// large fills, no line thinner than 6 px, text never under 29 px (20 px caps).
import { videoMatte } from "./stage-matte";
import { composite } from "./stage-layers";
import type { chromeRenderer } from "./stage-brand";
import { drawBand } from "./stage-booth";
import { music } from "./stage-music";
import { drawMark } from "./stage-mark";
import { clipFrame, copiedFrame, mediaRect } from "./stage-live";
import { shaderPicture, userLogo } from "./shader/stage";
import { lastTrackTicker, startingSoon, flatLogo } from "./stage-captions";
import type { LastTrack } from "./stage-last-track";
import type { PreviewPerformance } from "./stage-resolution";
import { cameraShows, drawCamera } from "./stage-camera";
import { drawMedia } from "./stage-effects";
import type { Anchor } from "./transport-view";
import { defaultWaveBackground, type Layout, type Zone } from "./stage-layout";
import {
  centred,
  colorOf,
  dim,
  face,
  fit,
  ink,
  MIN,
  soft,
  type Ctx,
} from "./stage-canvas";
import { drawDeck, drawWaveform, mirrorTracks } from "./stage-decks";
import { performanceView } from "./stage-show";
import { drawRoomCode } from "./stream-layout";
import { drawDjs } from "./dj-board";

/** One deck as the page sees it this frame. */
export type DeckView = {
  index: number;
  id: string;
  rev: number;
  length: number;
  pos: number;
  bpm: number;
  beat: number;
  grid: number;
  /** Where its phrases start, in frames. */
  lines?: number[];
  drop: number;
  cue: number;
  key: string;
  title: string;
  artist?: string;
  loadedBy?: string;
  multipleDjs?: boolean;
  /** Current deck owner, or a public solo name when the layer is in use. */
  dj?: string;
  playing: boolean;
  privateTrack: boolean;
  /** Audible at some point since it loaded. */
  heard: boolean;
  /** Currently playing through both the channel and master. */
  onAir?: boolean;
  /** How far its waveform is faded in, 0..1. */
  lane?: number;
  /** Halo, smoothed 0..1 with a slow release. */
  glow: number;
  /** Post-fader level, smoothed (attack ~60 ms, release ~350 ms). */
  level: number;
  /** The same as it arrived. */
  raw?: number;
  /** 1 is one second of the file each second; jog and brake move it. */
  speed?: number;
  /** The channel fader and low EQ: 1 is up and flat, 0 is down and cut. */
  fader?: number;
  low?: number;
  /** Which parts sound: 1 drums, 2 vocal, 4 instruments, 8 bass, 16 others. */
  parts?: number;
  /** False when nobody knows where the beats are. */
  hasGrid?: boolean;
  /** Two linear colours from the cover. */
  tints?: number[];
  bins?: Uint8Array;
  cover?: CanvasImageSource;
  loop_in: number;
  loop_out: number;
};
export type Scene = {
  roomCode?: string;
  lastTrack?: LastTrack;
  /** Separate GPU history for surfaces drawn in the same browser document. */
  shaderScope?: object;
  performance?: PreviewPerformance;
  frame?: Anchor;
  t: number;
  /** Decks the app reports; zones past this draw a placeholder. */
  count: number;
  /** Waveform lanes: the decks the DJ has in view. */
  lanes?: number;
  deck: (zone: Zone) => DeckView | undefined;
  background?: HTMLCanvasElement;
  /** Leave out the layout's background colour. */
  clear?: boolean;
  chrome?: ReturnType<typeof chromeRenderer>;
  /** A null local capture is explicitly off. Never consult the desktop feed. */
  windowFrame?: ImageBitmap | HTMLCanvasElement | null;
  spoutFrame?: ImageBitmap;
  webcamFrame?: { canvas: HTMLCanvasElement; number: number } | null;
  image: (src: string) => CanvasImageSource | undefined;
  /** A playing clip with a frame to show, or why there is none. */
  clip: (src: string) => HTMLVideoElement | "loading" | "missing";
  test: boolean;
};

function placeholder(ctx: Ctx, zone: Zone, w: number, h: number) {
  ctx.fillStyle = "#0c1218";
  ctx.fillRect(0, 0, w, h);
  ctx.strokeStyle = "#2b3644";
  ctx.lineWidth = 6;
  ctx.strokeRect(3, 3, w - 6, h - 6);
  const px = Math.max(MIN, Math.min(h / 4, 64));
  const two = h >= px * 2.6;
  ctx.translate(0, two ? -px * 0.45 : 0);
  centred(ctx, zone.content.toUpperCase(), w, h, px, soft, 16);
  if (two) {
    ctx.translate(0, px * 1.05);
    centred(ctx, "later", w, h, MIN, dim, 16);
    ctx.translate(0, -px * 1.05);
  }
  ctx.translate(0, two ? px * 0.45 : 0);
}
function testCard(ctx: Ctx, zone: Zone, index: number, w: number, h: number) {
  ctx.fillStyle = `hsl(${(index * 67) % 360} 55% 28%)`;
  ctx.fillRect(0, 0, w, h);
  const edge = Math.max(6, Math.min(w, h) * 0.04);
  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = edge;
  ctx.strokeRect(edge / 2, edge / 2, w - edge, h - edge);
  // Top-left corner block and an up arrow show rotation and flips in-world.
  const c = Math.max(16, Math.min(w, h) * 0.16);
  ctx.fillStyle = "#ffd060";
  ctx.fillRect(edge, edge, c, c);
  ctx.fillStyle = "#ffffff";
  ctx.beginPath();
  ctx.moveTo(w / 2, edge * 2);
  ctx.lineTo(w / 2 + c * 0.6, edge * 2 + c * 0.7);
  ctx.lineTo(w / 2 - c * 0.6, edge * 2 + c * 0.7);
  ctx.fill();
  const px = Math.max(16, Math.min(h / 6, 56));
  // Short zones keep the id and the orientation line only.
  const lines = [
    zone.id,
    `rot ${zone.rotate}° · flip ${zone.flip || "none"}`,
    `${Math.round(zone.lw)}×${Math.round(zone.lh)} · ${zone.content}`,
  ].slice(0, h >= px * 4 ? 3 : h >= px * 2.6 ? 2 : 1);
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  lines.forEach((text, i) => {
    const size = i ? px * 0.6 : px;
    ctx.font = face(Math.max(14, size), i ? 600 : 700);
    const wide = ctx.measureText(text).width;
    if (wide > w * 0.9)
      ctx.font = face(Math.max(12, (size * w * 0.9) / wide), i ? 600 : 700);
    ctx.fillStyle = "#ffffff";
    ctx.fillText(
      fit(ctx, text, w * 0.92),
      w / 2,
      h / 2 + (i - (lines.length - 1) / 2) * px * 0.95,
    );
  });
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
}

function needsGutter(zone: Zone) {
  return (
    !zone.overlay &&
    // An explicit transparent backing must show the layer below the inset.
    !(
      zone.content === "waveform" &&
      ((zone.waveBackground ?? defaultWaveBackground(zone.waveStyle)) < 1 ||
        (zone.waveStyle === "mix" && zone.waveAlign !== "fill"))
    ) &&
    zone.blend === "normal" &&
    !zone.mask &&
    zone.opacity === 1 &&
    (zone.opacityBand === "off" || zone.opacityDepth === 0) &&
    zone.inset > 0
  );
}

function layerMask(zone: Zone, s: Scene, w: number, h: number, scale: number) {
  return zone.mask.endsWith(".webm")
    ? videoMatte(
        s.clip(zone.mask),
        zone.invertMask,
        zone.maskFeather,
        zone.maskBias,
        s.performance ? Math.max(1, Math.ceil(w * scale)) : undefined,
        s.performance ? Math.max(1, Math.ceil(h * scale)) : undefined,
      )
    : zone.mask
      ? s.image(zone.mask)
      : undefined;
}

export function drawScene(ctx: Ctx, layout: Layout, s: Scene) {
  const scale = ctx.canvas.width / layout.w;
  ctx.setTransform(scale, 0, 0, ctx.canvas.height / layout.h, 0, 0);
  ctx.globalAlpha = 1;
  ctx.fillStyle = layout.background;
  if (s.clear) ctx.clearRect(0, 0, layout.w, layout.h);
  else ctx.fillRect(0, 0, layout.w, layout.h);
  layout.zones.forEach((zone, i) => {
    if (
      zone.bypassed ||
      (zone.content === "last-track" && !s.test && !s.lastTrack) ||
      (zone.content === "room-code" && !s.test && !s.roomCode)
    )
      return;
    ctx.save();
    // A turned surface cannot paint into neighbouring packed UVs or gutters.
    ctx.beginPath();
    ctx.rect(zone.x, zone.y, zone.w, zone.h);
    ctx.clip();
    ctx.translate(zone.x + zone.w / 2, zone.y + zone.h / 2);
    ctx.rotate((zone.rotate * Math.PI) / 180);
    ctx.scale(
      zone.flip.includes("h") ? -1 : 1,
      zone.flip.includes("v") ? -1 : 1,
    );
    ctx.translate(-zone.lw / 2, -zone.lh / 2);
    ctx.beginPath();
    ctx.rect(0, 0, zone.lw, zone.lh);
    ctx.clip();
    if (s.test && zone.id !== "dmx") testCard(ctx, zone, i, zone.lw, zone.lh);
    else {
      // The inset is a dark gutter between neighbouring surfaces.
      ctx.fillStyle = "#000000";
      if (needsGutter(zone)) ctx.fillRect(0, 0, zone.lw, zone.lh);
      const g = zone.inset,
        w = zone.lw - g * 2,
        h = zone.lh - g * 2;
      ctx.translate(g, g);
      ctx.beginPath();
      ctx.rect(0, 0, w, h);
      ctx.clip();
      composite(
        ctx,
        zone,
        w,
        h,
        music,
        layerMask(zone, s, w, h, scale),
        (layer) =>
          zone.content === "mark"
            ? drawMark(layer, w, h, s.t, music, ctx)
            : content(
                layer,
                zone,
                zone.content === "chrome"
                  ? { ...s, background: ctx.canvas }
                  : s,
                w,
                h,
                layout,
                scale,
              ),
        scale,
      );
    }
    ctx.restore();
  });
  if (
    !s.test &&
    layout.shaderLogo &&
    !layout.zones.some(
      (z) => z.content === "shader" && !z.bypassed && z.opacity > 0,
    )
  ) {
    const logo = userLogo();
    if (logo) flatLogo(ctx, layout, logo);
  }
}

function drawBackdrop(ctx: Ctx, color: string, w: number, h: number) {
  if (color === "transparent") return ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = color;
  return ctx.fillRect(0, 0, w, h);
}

function content(
  ctx: Ctx,
  zone: Zone,
  s: Scene,
  w: number,
  h: number,
  layout: Layout,
  scale: number,
) {
  switch (zone.content) {
    case "djs":
      return drawDjs(ctx, zone, w, h, scale);
    case "starting-soon":
      return startingSoon(ctx, w, h, zone.text);
    case "last-track":
      return lastTrackTicker(ctx, w, h, s.t, s.lastTrack, zone);
    case "room-code":
      if (s.roomCode)
        drawRoomCode(ctx, s.roomCode, !!zone.join, w, h, s.t, music);
      return;
    case "deck":
      return drawDeck(ctx, zone, s, w, h, layout);
    case "waveform":
      return drawWaveform(ctx, zone, s, w, h, layout);
    case "mirror":
      return zone.display === "track"
        ? mirrorTracks(ctx, zone, s, w, h, layout)
        : performanceView(ctx, zone, s, w, h, layout);
    case "show":
    case "spectrum":
    case "wash":
      return performanceView(ctx, zone, s, w, h, layout);
    case "ring":
      return drawBand(ctx, zone, w, h, layout);
    case "blank":
      return drawBackdrop(ctx, zone.color, w, h);
    case "text":
      ctx.fillStyle = "#0b1118";
      ctx.fillRect(0, 0, w, h);
      return centred(
        ctx,
        zone.text,
        w,
        h,
        Math.max(MIN, h * 0.5),
        ink,
        Math.max(MIN, h / 6 / 0.7),
      );
    default:
      return media(ctx, zone, s, w, h, layout);
  }
}

function media(
  ctx: Ctx,
  zone: Zone,
  s: Scene,
  w: number,
  h: number,
  layout: Layout,
) {
  switch (zone.content) {
    case "chrome": {
      if (!s.chrome) return;
      const logo = s.chrome(s.background ?? ctx.canvas, s.t, music.energy);
      const scale = Math.min(w / logo.width, h / logo.height);
      return ctx.drawImage(
        logo,
        (w - logo.width * scale) / 2,
        (h - logo.height * scale) / 2,
        logo.width * scale,
        logo.height * scale,
      );
    }
    case "spout": {
      const frame = s.spoutFrame;
      if (!frame) return;
      return drawMedia(
        ctx,
        frame,
        mediaRect(zone, layout.zones, frame.width, frame.height),
        zone,
        music,
        s.t,
      );
    }
    case "window": {
      ctx.fillStyle = s.windowFrame === null ? "#000" : "#080d14";
      ctx.fillRect(0, 0, w, h);
      const image = s.windowFrame;
      if (image === null) return;
      if (!image)
        return centred(
          ctx,
          "Selecta window",
          w,
          h,
          Math.max(MIN, h / 12),
          soft,
          16,
        );
      const scale = Math.min(w / image.width, h / image.height);
      const width = scale * image.width,
        height = scale * image.height;
      return ctx.drawImage(
        image,
        (w - width) / 2,
        (h - height) / 2,
        width,
        height,
      );
    }
    case "shader":
      return shader(ctx, zone, s, w, h, layout);
    case "clip":
      return clip(ctx, zone, s, w, h, layout);
    case "webcam":
      return camera(ctx, zone, s, w, h, layout);
    case "image":
      return image(ctx, zone, s, w, h, layout);
    default:
      return placeholder(ctx, zone, w, h);
  }
}

function shader(
  ctx: Ctx,
  zone: Zone,
  s: Scene,
  w: number,
  h: number,
  layout: Layout,
) {
  // Neighbouring screens can each show their part of one wide picture.
  const size = s.performance ? 0.5 : ctx.canvas.width / layout.w;
  const wide = w * zone.parts;
  const made = shaderPicture(
    ...([zone.scene, wide * size, h * size, s.t, music] as const),
    zone.intensity,
    s.shaderScope,
    layout.sceneMix,
    layout.shaderLogo,
  );
  if (!made)
    return zone.id.startsWith("ring-")
      ? drawBand(ctx, zone, w, h, layout)
      : performanceView(ctx, zone, s, w, h, layout);
  if (wide > h * 6) {
    // Each part of a long strip wears the middle of the picture. Mirroring
    // would hide the joins, but it would also turn the logo round.
    const band = (made.w * h) / w;
    return ctx.drawImage(
      made.canvas,
      ...([0, made.y + (made.h - band) / 2, made.w, band] as const),
      ...([0, 0, w, h] as const),
    );
  }
  const cut = made.w / zone.parts;
  return ctx.drawImage(
    made.canvas,
    ...([zone.part * cut, made.y, cut, made.h, 0, 0, w, h] as const),
  );
}

function clip(
  ctx: Ctx,
  zone: Zone,
  s: Scene,
  w: number,
  h: number,
  layout: Layout,
) {
  const v = s.clip(zone.src);
  ctx.fillStyle = "#0b1118";
  ctx.fillRect(0, 0, w, h);
  const frame = typeof v === "string" ? undefined : clipFrame(v, s.t);
  if (s.performance && typeof v !== "string") {
    const key = copiedFrame(v);
    if (key !== undefined) s.performance.picture(v, key, s.t);
  }
  if (!frame)
    return centred(
      ctx,
      v === "missing" ? `put ${zone.src} in Stage/media` : zone.src,
      w,
      h,
      Math.max(MIN, h / 10),
      v === "missing" ? soft : dim,
      16,
    );
  return drawMedia(
    ctx,
    frame,
    mediaRect(zone, layout.zones, frame.width, frame.height),
    zone,
    music,
    s.t,
  );
}

function camera(
  ctx: Ctx,
  zone: Zone,
  s: Scene,
  w: number,
  h: number,
  layout: Layout,
) {
  if (s.webcamFrame === null) {
    ctx.fillStyle = "#000";
    return ctx.fillRect(0, 0, w, h);
  }
  const shows = s.webcamFrame ? 1 : cameraShows();
  // A venue screen plays the standard show wherever the DJ is not.
  if (!zone.overlay && (shows < 1 || zone.shape !== "full" || zone.key)) {
    ctx.save();
    performanceView(ctx, zone, s, w, h, layout);
    ctx.restore();
  }
  return drawCamera(
    ...([ctx, zone, w, h, shows] as const),
    zone.borderColor === "selecta"
      ? "#78eade"
      : zone.borderColor === "deck"
        ? colorOf(layout, Math.max(0, music.lead))
        : zone.borderColor,
    s.image(zone.src) as HTMLImageElement | undefined,
    music,
    s.t,
    s.webcamFrame,
  );
}

function image(
  ctx: Ctx,
  zone: Zone,
  s: Scene,
  w: number,
  h: number,
  layout: Layout,
) {
  const img = s.image(zone.src);
  if (zone.overlay && !img) return;
  if (!zone.overlay) {
    ctx.fillStyle = "#0b1118";
    ctx.fillRect(0, 0, w, h);
  }
  if (!img) return centred(ctx, zone.src, w, h, Math.max(MIN, h / 6), dim, 16);
  const iw = (img as HTMLImageElement).width || w,
    ih = (img as HTMLImageElement).height || h;
  return drawMedia(
    ctx,
    img,
    mediaRect(zone, layout.zones, iw, ih),
    zone,
    music,
    s.t,
  );
}

/** Shown instead of the layout while the app is not answering. */
export function standby(
  ctx: Ctx,
  w: number,
  h: number,
  t: number,
  audience = false,
) {
  ctx.resetTransform();
  ctx.fillStyle = "#05080c";
  ctx.fillRect(0, 0, w, h);
  // Keep diagnostics and the last track off the venue screens on disconnect.
  if (audience) {
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, w, h);
    return;
  }
  // A slow breath, never below 60 % brightness.
  const k = 0.8 + 0.2 * Math.sin(t / 900);
  ctx.globalAlpha = k;
  centred(ctx, "STAGE STANDBY", w, h * 0.85, 72, ink);
  ctx.globalAlpha = 1;
  ctx.translate(0, h * 0.12);
  centred(ctx, "Waiting for Selecta", w, h, 36, soft);
  ctx.resetTransform();
}
export function problem(
  ctx: Ctx,
  w: number,
  h: number,
  heading: string,
  text: string,
) {
  ctx.resetTransform();
  ctx.fillStyle = "#05080c";
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = "#ffd060";
  ctx.fillRect(48, 48, 12, h - 96);
  ctx.font = face(48, 700);
  ctx.fillStyle = ink;
  ctx.textBaseline = "top";
  ctx.fillText(heading, 84, 56);
  ctx.font = face(MIN);
  text
    .split("\n")
    .slice(0, 14)
    .forEach((line, i) =>
      ctx.fillText(fit(ctx, line, w - 140), 84, 130 + i * 38),
    );
  ctx.textBaseline = "alphabetic";
}
