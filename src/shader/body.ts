// The logo as one body. It has a place, a size, a lean and a swing, and it
// only ever travels from where it is: springs pull it, drums push it. Scenes
// and changes of scene say where it should be; nobody sets it down anywhere.
// No browser APIs: Tests/shader-body.mjs runs it directly.
import { GROW, POUR, TWIN, WIPE, wears, type Plan } from "./director.ts";
import type { Signal } from "./signals";

/** Across and up as parts of the room there is at that size, and the size,
 * where 1 is as large as the picture can hold. */
export type Place = [x: number, y: number, size: number];
/** What the shaders read: x, y, size and lean, then swing, how far it is
 * filled, how far it is lit, and how far it dims what is behind it. */
export type Look = Float32Array;
/** Half the picture's width, and half the logo's width and height at size 1. */
export type Room = [wide: number, w: number, h: number];

const FAR = Math.log2(0.1),
  STEP = 1 / 240;
const clamp = (x: number, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, x));
type Spring = { at: number; v: number };
const spring = (at = 0): Spring => ({ at, v: 0 });
const pull = (s: Spring, to: number, w: number, damp: number) => {
  s.v += (w * w * (to - s.at) - 2 * damp * w * s.v) * STEP;
  s.at += s.v * STEP;
};

type Want = {
  x: number;
  y: number;
  /** log2 of the size. */
  size: number;
  fill: number;
  dim: number;
  lit: number;
  /** On its way out: through the lens, or into a point. */
  gone?: boolean;
};

export class Body {
  readonly look: Look = new Float32Array([0, 0, 0.1, 0, 0, 0, 0, 0]);
  private x = spring();
  private y = spring();
  private size = spring(FAR);
  private bump = spring();
  private lean = spring();
  private shove = spring();
  private swing = spring();
  private fill = 0;
  private dim = 0;
  private lit = 0;
  private last = NaN;
  private clock = 0;
  private kicks = -1;
  private snares = -1;
  private flight = 0;

  /** Nobody can see it. */
  get hidden() {
    return this.lit < 0.01;
  }

  /** Where it should be now, or nothing if nobody asks for it. */
  private want(
    s: Signal,
    plan: Plan,
    [wide, w, h]: Room,
    place: Place | undefined,
    was: Place | undefined,
    drain: number[] | undefined,
  ): Want | undefined {
    const middle = { x: 0, y: 0, fill: 1, dim: 0.5, lit: 1 };
    const { from, kind, mix } = plan;
    if (from && kind === GROW)
      return plan.flew < 0
        ? { ...middle, size: Math.log2(0.97), fill: 0, dim: 0 }
        : { ...middle, size: 1, fill: 0, dim: 0, lit: 0 };
    // One logo at a time: a scene that has its own needs no other over it.
    const taken = wears(plan.scene) || wears(from);
    if (
      !taken &&
      from &&
      kind === TWIN &&
      (s.due < 8 || mix > 0.35 || plan.flew >= 0)
    )
      return plan.flew < 0
        ? { ...middle, size: Math.log2(0.62), dim: 0 }
        : // A scene about the logo keeps it; anywhere else it flies past.
          { ...middle, size: place ? 0.35 : 2.4, dim: 0, gone: !place };
    if (s.hush || (plan.home > 0 && !taken))
      return { ...middle, size: -0.25, dim: 0.45, fill: s.hush ? 0 : 1 };
    if (plan.stamp >= 0 && !taken)
      return plan.stamp < 3.2
        ? { ...middle, size: -0.3 }
        : { ...middle, size: 2.6, gone: true };
    // The old scene keeps it for the first half of a change.
    const spot =
      was && mix < (taken ? 0.25 : 0.5)
        ? was
        : taken && mix < 0.75
          ? undefined
          : place;
    if (spot) {
      const [fx, fy, size] = spot;
      // Laid down whole on the bar for a beat and a half, then only drawn.
      const down = s.beat % 4;
      const whole = s.dropAge < 3 || (!s.quiet && down < 1.4);
      return {
        x: fx * Math.max(0, wide - w * size - 0.08),
        y: fy * Math.max(0, 1 - h * size - 0.06),
        size: Math.log2(size),
        fill: +whole,
        dim: whole ? 0.45 : 0,
        lit: s.quiet ? 0.8 : 1,
      };
    }
    if (was && drain && kind === POUR)
      return {
        ...{ x: drain[0], y: drain[1], size: -5 },
        ...{ fill: 1, dim: 0, lit: 1, gone: true },
      };
  }

  /** Once per picture. */
  step(
    t: number,
    s: Signal,
    plan: Plan,
    room: Room,
    place?: Place,
    was?: Place,
    drain?: number[],
  ) {
    if (t === this.last) return;
    const ms = Number.isFinite(this.last) ? clamp(t - this.last, 0, 100) : 0;
    this.last = t;
    const want = this.want(s, plan, room, place, was, drain);
    if (want && !want.gone && this.hidden) {
      // It comes from far away, a little nearer the middle than it will be.
      this.x = spring(want.x * 0.6);
      this.y = spring(want.y * 0.6);
      this.size = spring(FAR);
      this.fill = want.fill;
    }
    // Drums push it. The first count is not a hit.
    if (s.kicks !== this.kicks && this.kicks >= 0) this.bump.v += 1.8 * s.kick;
    if (s.snares !== this.snares && this.snares >= 0) {
      const way = s.snares % 2 ? 1 : -1;
      this.lean.v += way * 0.95 * s.snare;
      this.shove.v += way * 0.45 * s.snare;
    }
    this.kicks = s.kicks;
    this.snares = s.snares;

    const wipe = plan.from && plan.kind === WIPE;
    if (!wipe) this.flight = 0;
    else if (!this.flight) this.flight = this.size.at || 1e-6;
    const sec = ms / 1000,
      out = !want || want.gone;
    this.clock += sec;
    // It is never quite still.
    const dx = 0.05 * Math.sin(this.clock * 1.4),
      dy = 0.03 * Math.sin(this.clock * 2.02);
    for (let i = Math.round(sec / STEP); i > 0; i--) {
      const small = want ? 0.6 + 0.4 * Math.min(1, 2 ** this.size.at) : 1;
      pull(this.x, want ? want.x + dx : this.x.at, 4, 0.8);
      pull(this.y, want ? want.y + dy : this.y.at, 4, 0.8);
      if (!wipe) {
        const near = this.size.at > -1.2 && !want?.gone;
        pull(this.size, want ? want.size : 2.6, near ? 4 : 2.4, 0.85);
        // Even flying at the lens it can be followed.
        this.size.v = Math.min(this.size.v, 2.9);
      }
      pull(this.bump, 0, 22, 0.35);
      pull(this.lean, 0, 9, 0.3);
      pull(this.shove, 0, 9, 0.5);
      pull(this.swing, clamp(-0.55 * this.x.v, -0.35, 0.35) * small, 5, 0.5);
    }
    if (wipe) {
      // It flies at the camera, and the new picture is inside it.
      const e = plan.mix * (0.55 + 0.45 * plan.mix);
      const to = this.flight + (5.6 - this.flight) * e;
      this.size = { at: to, v: 0 };
    }
    const toward = (v: number, to: number, up: number, down: number) =>
      to > v ? Math.min(to, v + ms / up) : Math.max(to, v - ms / down);
    // It fills like a glass in a quarter beat and drains in twice that.
    // On its way out it stays as solid as it was.
    this.fill = toward(
      this.fill,
      wipe ? 0 : (want?.fill ?? this.fill),
      90,
      260,
    );
    this.dim = toward(this.dim, wipe ? 0 : (want?.dim ?? 0), 230, 400);
    // Close to the lens it fades; far away it is too small to be missed.
    const past = out && this.size.at > 1.15;
    if (!wipe && this.size.at > 3.5) this.lit = 0;
    this.lit = toward(
      this.lit,
      wipe ? 1 : past || (out && this.size.at < -3) ? 0 : (want?.lit ?? 1),
      250,
      past ? 260 : 350,
    );
    if (!wipe && this.hidden) this.size = spring(FAR);
    this.look.set([
      ...[this.x.at + this.shove.at, this.y.at],
      ...[2 ** this.size.at * (1 + this.bump.at), this.lean.at],
      ...[this.swing.at, this.fill, this.lit, this.dim],
    ]);
  }
}
