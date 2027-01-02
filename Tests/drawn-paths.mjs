// Keeps what was last drawn on each canvas, as the text of its paths.
export const drawnPaths = `{
  const text = new WeakMap(), pen = CanvasRenderingContext2D.prototype;
  window.draws = 0;
  window.Path2D = class extends Path2D {
    constructor(d) { super(d); text.set(this, d); }
    addPath(path, by) { super.addPath(path, by); text.set(this, text.get(path)); }
  };
  const { clearRect, fill, stroke } = pen;
  pen.clearRect = function (...a) { draws++; this.canvas.paths = []; clearRect.apply(this, a); };
  pen.fill = function (path) { this.canvas.paths?.push(text.get(path)); fill.call(this, path); };
  pen.stroke = function (path) { this.canvas.paths?.push(text.get(path)); stroke.call(this, path); };
}`;
