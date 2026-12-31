export type Point = [number, number];
type Knot = {
  x: number;
  y: number;
  debt: number;
  cost: number;
  /** Since the knot before. */
  ms: number;
};

// What the room accepts for one stroke (MAX_POINTS in annotations.rs).
const maxKnots = 384;
// Pixels between knots, and how far thinning may move the line.
const gap = 3;
const tolerance = 0.7;
// A pen that rests longer than this only paused. A stroke leaves again in no
// less and no more time than these.
const pause = 120;
const [shortest, longest] = [600, 4000];

const mix = (a: number, b: number, c: number, d: number, t: number) => {
  const u = 1 - t;
  return u * u * u * a + 3 * u * u * t * b + 3 * u * t * t * c + t * t * t * d;
};

// How far a knot's handles reach, per pixel of the line beside it. Between
// lines of like length they follow the circle through its neighbours. Beside
// a much shorter one the long line keeps its direction, or it would bulge
// next to every corner. A sharp corner has no handles.
function lean(a: Point | undefined, b: Point, c: Point | undefined): Point {
  if (!a || !c) return [0, 0];
  const [ux, uy, vx, vy] = [b[0] - a[0], b[1] - a[1], c[0] - b[0], c[1] - b[1]];
  const [u, v] = [Math.hypot(ux, uy), Math.hypot(vx, vy)];
  if (!u || !v) return [0, 0];
  const bias = -2 * Math.sqrt(Math.min(u, v) / Math.max(u, v));
  const [m, n] = [u ** bias, v ** bias];
  const [x, y] = [ux * m + vx * n, uy * m + vy * n];
  const turn = (ux * vx + uy * vy) / (u * v);
  const reach = Math.max(0, Math.min(1, turn / 0.7)) / 3;
  const size = Math.hypot(x, y) || 1;
  return [(x / size) * reach, (y / size) * reach];
}

// The two control points between b and c.
function bend(
  a: Point | undefined,
  b: Point,
  c: Point,
  d: Point | undefined,
): [Point, Point] {
  const size = Math.hypot(c[0] - b[0], c[1] - b[1]);
  const from = lean(a, b, c);
  const to = lean(b, c, d);
  return [
    [b[0] + from[0] * size, b[1] + from[1] * size],
    [c[0] - to[0] * size, c[1] - to[1] * size],
  ];
}

const at = (k: Knot | undefined): Point | undefined => k && [k.x, k.y];

function along(knots: Knot[], i: number, j: number, k: number, l: number) {
  const b = at(knots[j])!;
  const c = at(knots[k])!;
  const [p, q] = bend(at(knots[i]), b, c, at(knots[l]));
  return (t: number) =>
    [0, 1].map((n) => mix(b[n], p[n], q[n], c[n], t)) as Point;
}

// How far the curve would move without a knot, there and on either side of it.
// The debt is what earlier removals beside it already cost.
function cost(knots: Knot[], i: number) {
  const { x, y, debt } = knots[i];
  const before = Math.hypot(x - knots[i - 1].x, y - knots[i - 1].y);
  const after = Math.hypot(x - knots[i + 1].x, y - knots[i + 1].y);
  const part = before / (before + after || 1);
  const without = along(knots, i - 2, i - 1, i + 1, i + 2);
  const moved = ([px, py]: Point, t: number) => {
    const [qx, qy] = without(t);
    return Math.hypot(px - qx, py - qy);
  };
  return (
    debt +
    Math.max(
      moved([x, y], part),
      moved(along(knots, i - 2, i - 1, i, i + 1)(0.5), part / 2),
      moved(along(knots, i - 1, i, i + 1, i + 2)(0.5), (1 + part) / 2),
    )
  );
}

function price(knots: Knot[], around: number) {
  const end = Math.min(knots.length - 4, around + 2);
  for (let i = Math.max(1, around - 2); i <= end; i++)
    knots[i].cost = cost(knots, i);
}

// A mouse reports whole pixels, which makes a slow line jagged. Half a pixel
// toward its neighbours is enough to undo that and leaves corners alone.
function settle(a: Knot, b: Knot, c: Knot) {
  const x = (a.x + c.x) / 2 - b.x;
  const y = (a.y + c.y) / 2 - b.y;
  const part = Math.min(0.5, 0.5 / (Math.hypot(x, y) || 1));
  b.x += x * part;
  b.y += y * part;
}

/** A pen stroke while it is drawn. It is thinned as it grows, so the finished
 * line is the one already on the screen. */
export class PenStroke {
  private knots: Knot[] = [];
  private at = 0;

  get length() {
    return this.knots.length;
  }

  // As the pen shows them and as the room gets them.
  get points(): Point[] {
    return this.knots.map(({ x, y }) => [x, y]);
  }

  /** Milliseconds from point to point, as it leaves again. */
  get times() {
    const all = this.knots.map((k) => k.ms);
    const sum = all.reduce((a, b) => a + b, 0);
    if (!sum)
      return all.map((_, i) => (i ? shortest / (all.length - 1) : 0) | 0);
    const pace = Math.max(shortest, Math.min(longest, sum)) / sum;
    return all.map((ms) => Math.floor(ms * pace));
  }

  add(x: number, y: number, now = 0) {
    const { knots } = this;
    const ms = knots.length ? Math.max(0, Math.min(pause, now - this.at)) : 0;
    this.at = now;
    const [last, tip] = knots.slice(-2);
    // The newest knot follows the pointer until it is far enough to stay,
    // or the pointer turns back and makes it the point of a corner.
    if (tip) {
      if (tip.x === x && tip.y === y) {
        tip.ms += ms;
        return;
      }
      const [dx, dy] = [tip.x - last.x, tip.y - last.y];
      if (
        Math.hypot(dx, dy) < gap &&
        dx * (x - tip.x) + dy * (y - tip.y) >= 0
      ) {
        tip.x = x;
        tip.y = y;
        tip.ms += ms;
        return;
      }
    }
    knots.push({ x, y, debt: 0, cost: Infinity, ms });
    const n = knots.length;
    if (n < 4) return;
    settle(knots[n - 4], knots[n - 3], knots[n - 2]);
    price(knots, n - 3);
    this.thin();
  }

  // Greedy simplification: drop the knots the curve misses least.
  private thin() {
    const { knots } = this;
    for (;;) {
      let i = 0;
      let least = Infinity;
      knots.forEach((k, j) => {
        if (k.cost < least) {
          i = j;
          least = k.cost;
        }
      });
      if (!i || (least >= tolerance && knots.length <= maxKnots)) return;
      for (const near of [knots[i - 1], knots[i + 1]])
        near.debt = Math.max(near.debt, least);
      knots[i + 1].ms += knots[i].ms;
      knots.splice(i, 1);
      price(knots, i);
    }
  }
}

/** How far along the curve each point is. */
export function alongCurve(line: Point[]) {
  let sum = 0;
  return line.map((c, i) => {
    if (!i) return 0;
    const b = line[i - 1];
    const [p, q] = bend(line[i - 2], b, c, line[i + 1]);
    let [ax, ay] = b;
    for (let step = 1; step <= 8; step++) {
      const [x, y] = [0, 1].map((n) => mix(b[n], p[n], q[n], c[n], step / 8));
      sum += Math.hypot(x - ax, y - ay);
      [ax, ay] = [x, y];
    }
    return sum;
  });
}

/** From a point to the nearest place on the curve through a line's points. */
export function distance(line: Point[], [x, y]: Point) {
  let least = Infinity;
  for (let i = 1; i < line.length; i++) {
    const [b, c] = [line[i - 1], line[i]];
    const [p, q] = bend(line[i - 2], b, c, line[i + 1]);
    let [ax, ay] = b;
    for (let step = 1; step <= 8; step++) {
      const [ex, ey] = [0, 1].map((n) => mix(b[n], p[n], q[n], c[n], step / 8));
      const [dx, dy] = [ex - ax, ey - ay];
      const along = ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1);
      const t = Math.max(0, Math.min(1, along));
      least = Math.min(least, Math.hypot(ax + t * dx - x, ay + t * dy - y));
      [ax, ay] = [ex, ey];
    }
  }
  return least;
}

/** A smooth path through every point. */
export function smoothPath(points: Point[]) {
  return points
    .map((c, i) => {
      if (!i) return "M" + c;
      const [p, q] = bend(points[i - 2], points[i - 1], c, points[i + 1]);
      return (
        "C" + [p, q, c].map(([x, y]) => +x.toFixed(2) + "," + +y.toFixed(2))
      );
    })
    .join("");
}
