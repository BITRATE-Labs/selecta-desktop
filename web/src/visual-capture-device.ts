import type { CaptureKind } from "../../src/visual-capture.ts";

export function trustedClick(event: Event) {
  return (
    typeof MouseEvent !== "undefined" &&
    event instanceof MouseEvent &&
    event.type === "click" &&
    event.isTrusted &&
    navigator.userActivation?.isActive !== false &&
    document.visibilityState === "visible"
  );
}

function choose(kind: CaptureKind, devices: MediaDevices) {
  if (kind === "webcam") {
    if (!devices?.getUserMedia)
      throw Error("Camera access is unavailable in this browser.");
    return devices.getUserMedia({
      video: {
        width: { ideal: 1280 },
        height: { ideal: 720 },
        frameRate: { ideal: 30 },
      },
      audio: false,
    });
  }
  if (!devices?.getDisplayMedia)
    throw Error("Window sharing is unavailable in this browser.");
  // Browsers may ignore these picker hints. Verify the returned track as well.
  const options = {
    video: { displaySurface: "window", frameRate: { ideal: 30 } },
    audio: false,
    monitorTypeSurfaces: "exclude",
    selfBrowserSurface: "exclude",
    surfaceSwitching: "exclude",
    systemAudio: "exclude",
    preferCurrentTab: false,
  } as const;
  return devices.getDisplayMedia(options);
}

function checkTrack(kind: CaptureKind, stream: MediaStream) {
  const [track] = stream.getVideoTracks();
  if (!track || stream.getTracks().length !== 1 || track.readyState !== "live")
    throw Error("Choose one video source without audio.");
  const { displaySurface } = track.getSettings();
  if (kind === "window") {
    if (displaySurface !== "window")
      throw Error(
        "Choose a single app window. Screens and tabs cannot be shared.",
      );
    if (
      /\b(selecta|google chrome|microsoft edge|firefox|brave|safari|chromium)\b/i.test(
        track.label,
      )
    )
      throw Error(
        "Choose another app to keep Selecta and browser controls private.",
      );
  } else if (displaySurface) {
    throw Error("Choose a camera.");
  }
  return track;
}

/** The owner can withdraw consent even while the browser picker is open. */
export async function openCapture(
  kind: CaptureKind,
  signal: AbortSignal,
  lost: () => void,
  devices = navigator.mediaDevices,
  makeVideo = () => document.createElement("video"),
) {
  signal.throwIfAborted();
  const stream = await choose(kind, devices);
  let video: HTMLVideoElement | undefined;
  const stop = () => {
    for (const track of stream.getTracks()) track.stop();
    if (video) {
      video.pause();
      video.srcObject = null;
    }
  };
  try {
    signal.throwIfAborted();
    const track = checkTrack(kind, stream);
    const ended = () => {
      if (!signal.aborted) lost();
    };
    track.addEventListener("ended", ended, { once: true, signal });
    track.addEventListener("mute", ended, { once: true, signal });
    stream.addEventListener("addtrack", ended, { once: true, signal });
    stream.addEventListener("removetrack", ended, { once: true, signal });
    signal.addEventListener("abort", stop, { once: true });
    video = makeVideo();
    video.muted = true;
    video.playsInline = true;
    video.srcObject = stream;
    video.addEventListener("error", ended, { once: true, signal });
    await video.play();
    signal.throwIfAborted();
    if (
      !video.videoWidth ||
      !video.videoHeight ||
      track.muted ||
      track.readyState !== "live"
    )
      throw Error("The selected source has no live picture.");
    // A browser can ignore the picker's surface-switching hint. Recheck the
    // track before rendering so a changed source never inherits approval.
    const view = video;
    const valid = () => {
      try {
        return view.srcObject === stream && checkTrack(kind, stream) === track;
      } catch {
        return false;
      }
    };
    return { video, valid };
  } catch (error) {
    signal.removeEventListener("abort", stop);
    if (!signal.aborted || !video) stop();
    throw error;
  }
}
