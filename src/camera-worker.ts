// Turns camera pictures into JPEGs away from the window's own thread. It
// reads the track directly: a minimised window gets no video or animation
// frames, and OBS must not notice.
type Read = { stream: ReadableStream<VideoFrame> };
const canvas = new OffscreenCanvas(1280, 720);
const ctx = canvas.getContext("2d", { alpha: false })!;
const small = new OffscreenCanvas(16, 9).getContext("2d", {
  alpha: false,
  willReadFrequently: true,
})!;
let light = 255,
  count = 0;

onmessage = async ({ data }: MessageEvent<Read>) => {
  const frames = data.stream.getReader();
  for (;;) {
    const { done, value: frame } = await frames.read();
    // The camera is off. Every picture is closed, so the device lets go.
    if (done) return close();
    try {
      await picture(frame);
    } catch {
      // The graphics card was reset. The next picture tries again.
      frame.close();
    }
  }
};

async function picture(frame: VideoFrame) {
  const { displayWidth: w, displayHeight: h } = frame;
  // ponytail: 1280 across. Raise it once DJs use the camera full screen.
  const scale = Math.min(1, 1280 / Math.max(w, h));
  const width = Math.round(w * scale),
    height = Math.round(h * scale);
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
  ctx.drawImage(frame, 0, 0, width, height);
  frame.close();
  if (count++ % 10 === 0) {
    small.drawImage(canvas, 0, 0, 16, 9);
    const { data: px } = small.getImageData(0, 0, 16, 9);
    light = 0;
    for (let i = 0; i < px.length; i += 4)
      light += (px[i] + px[i + 1] + px[i + 2]) / 3 / 144;
  }
  const jpeg = await canvas.convertToBlob({
    type: "image/jpeg",
    quality: 0.8,
  });
  postMessage({ jpeg, light });
}
