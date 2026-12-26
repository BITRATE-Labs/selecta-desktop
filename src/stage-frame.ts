// Chromium can report totalVideoFrames in batches. A presented frame is
// the unit we want to share across all surfaces using the same video.
const pending = new WeakMap<
  HTMLVideoElement,
  { time: number; picture: number; used: number }
>();

export function frameKey(video: HTMLVideoElement) {
  const time = video.currentTime;
  if (!video.requestVideoFrameCallback) return time;
  const now = performance.now();
  const last = pending.get(video);
  if (last) {
    last.used = now;
    // Some embedded browsers suspend frame callbacks for detached videos.
    return time >= last.time && time - last.time < 0.05 ? last.picture : time;
  }
  const state = { time, picture: time, used: now };
  pending.set(video, state);
  // Re-arm on presentation, even if a slower preview skipped this paint.
  function presented(_: number, info: VideoFrameCallbackMetadata) {
    if (performance.now() - state.used > 250) {
      pending.delete(video);
      return;
    }
    state.time = video.currentTime;
    // The playback clock may stand still across several actual pictures.
    state.picture = info?.mediaTime ?? state.time;
    video.requestVideoFrameCallback(presented);
  }
  video.requestVideoFrameCallback(presented);
  return time;
}
