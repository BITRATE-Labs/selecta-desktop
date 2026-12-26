/** Sizes a canvas to its box in device pixels, and draws again when that
 *  changes. Anything that moves with the music is drawn on a canvas: one DOM
 *  style change per frame makes Edge lay out the layers of the whole window
 *  again, which a laptop with a 4K window cannot do in time. */
export function fitCanvas(canvas: HTMLCanvasElement, draw: () => void) {
  const observer = new ResizeObserver(([entry]) => {
    const size = entry.devicePixelContentBoxSize?.[0];
    const { width: w, height: h } = entry.contentRect;
    const width = size?.inlineSize ?? Math.round(w * devicePixelRatio);
    const height = size?.blockSize ?? Math.round(h * devicePixelRatio);
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    draw();
  });
  try {
    // Also reports a new display scale at the same CSS size.
    observer.observe(canvas, { box: "device-pixel-content-box" });
  } catch {
    observer.observe(canvas);
  }
  return () => observer.disconnect();
}
