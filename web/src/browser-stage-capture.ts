import { frameKey } from "../../src/stage-frame.ts";
import type { Layout } from "../../src/stage-layout";
import type { Venue } from "../../src/visual-show";
import { getCapture } from "./visual-capture.ts";

type Picture = { canvas: HTMLCanvasElement; number: number; decoded: number };
const held = new Map<HTMLVideoElement, Picture>();
let number = 0;

export function forgetCaptures() {
  for (const frame of held.values()) frame.canvas.width = 0;
  held.clear();
}

export function black(canvas: HTMLCanvasElement) {
  if (!canvas.width || !canvas.height) return;
  // Reset clipping and compositing as well, even after an interrupted paint.
  const { width } = canvas;
  canvas.width = width;
  const ctx = canvas.getContext("2d");
  if (!ctx || ctx.isContextLost?.()) return;
  ctx.fillStyle = "#000";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
}

function liveVideo(video?: HTMLVideoElement): video is HTMLVideoElement {
  if (
    !video ||
    video.readyState < 2 ||
    video.paused ||
    video.error ||
    !video.videoWidth ||
    !video.videoHeight
  )
    return false;
  const track = (video.srcObject as MediaStream | null)?.getVideoTracks()[0];
  return (
    !!track && track.readyState === "live" && !track.muted && track.enabled
  );
}

/** Check the approved source before even a cache hit. A muted, ended or
 * replaced capture must never leave its last frame on the output. */
function picture(video?: HTMLVideoElement) {
  if (!liveVideo(video)) return;
  const cached = held.get(video);
  const decoded = frameKey(video);
  if (cached && cached.decoded === decoded) return cached;
  const canvas = cached?.canvas ?? document.createElement("canvas");
  const scale = Math.min(1, 1920 / video.videoWidth, 1080 / video.videoHeight);
  const w = Math.max(1, Math.round(video.videoWidth * scale)),
    h = Math.max(1, Math.round(video.videoHeight * scale));
  if (canvas.width !== w) canvas.width = w;
  if (canvas.height !== h) canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx || ctx.isContextLost?.()) return;
  try {
    ctx.drawImage(video, 0, 0, w, h);
  } catch {
    return;
  }
  const frame = { canvas, decoded, number: ++number };
  held.set(video, frame);
  return frame;
}

export function permitted(layout: Layout, venue?: Venue, revision?: number) {
  return layout.zones.every(
    ({ content }) =>
      (content !== "webcam" && content !== "window") ||
      !!getCapture(content, venue, venue ? revision : undefined),
  );
}

export function captures(layout: Layout, venue?: Venue, revision?: number) {
  if (!venue) revision = undefined;
  const webcam = layout.zones.some((z) => z.content === "webcam");
  const window = layout.zones.some((z) => z.content === "window");
  const webcamFrame = webcam
    ? (picture(getCapture("webcam", venue, revision)) ?? null)
    : undefined;
  const windowFrame = window
    ? (picture(getCapture("window", venue, revision))?.canvas ?? null)
    : undefined;
  return {
    webcamFrame,
    windowFrame,
    blocked: webcamFrame === null || windowFrame === null,
  };
}

export type CaptureFrames = ReturnType<typeof captures>;

// Reading the second source or the outgoing Take can revoke a grant
// synchronously. forgetCaptures then empties even frames read earlier in
// this paint. Treat those as off until the next permission check.
export function discardReleasedFrames(source?: CaptureFrames) {
  if (!source) return;
  if (source.webcamFrame?.canvas.width === 0) {
    source.webcamFrame = null;
    source.blocked = true;
  }
  if (source.windowFrame?.width === 0) {
    source.windowFrame = null;
    source.blocked = true;
  }
}
