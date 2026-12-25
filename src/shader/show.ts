// One screen's worth of shaders: a fixed scene, or whatever the director says.
// When two scenes meet, a glitch hits or the intensity is down, one more pass
// mixes the finished pictures. Otherwise a scene goes out as it is.
import {
  buffer,
  compile,
  context,
  contextAge,
  drop,
  listenIn,
  Meter,
  pass,
  present,
  Run,
  sample,
  settle,
  triangle,
  type Buffer,
  type Program,
} from "./engine";
import type { Plan } from "./director";
import { head, library } from "./glsl";
import type { Scene } from "./scene";
import type { Feed } from "./signals";

// Pictures arrive finished, so this works on screen colours, not on light.
const mixer =
  head +
  library +
  `
#line 1
#define KIND int(own[0] + .5)
#define T own[1]
#define GLITCH int(own[2] + .5)
#define FORCE own[3]
#define SEED own[4]
#define STAMP own[5]
#define SOFT own[6]
#define STEPS own[7]
#define DARK own[8]
#define LAND own[9]
#define HARD own[10]
#define DROP own[11]
vec3 old(vec2 uv) { return simAt(uv).rgb; }
vec3 new(vec2 uv) { return blur(uv); }
vec3 screenly(vec3 c) { return 1. - exp(-pow(max(c, 0.), vec3(1. / 2.2)) * 1.35); }

// The old picture turns to liquid and runs down the glass.
vec3 melt(vec2 uv, vec2 p) {
  // Rounded drops hang from a slow wave.
  float x = p.x * 3.2 + .5 * snoise(vec2(p.x * 1.7, SEED + 5.));
  float drip = .34 + .3 * snoise(vec2(p.x * 1.1 + SEED, 1)) + .3 * (1. - pow(abs(sin(x * 1.7)), .6)) * (.4 + .6 * rand(vec2(floor(x * 1.7 / PI), SEED)));
  float fall = pow(clamp((T - .5 * drip) / .5, 0., 1.), 1.6) * 1.12;
  float loose = smoothstep(0., .35, T);
  float lip = 1. - fall - uv.y;
  if (lip < 0.) return new(uv) * (1. - .55 * exp(lip * 9.) * step(.001, fall));
  // Thick at the lip: it bends what is in it and catches the light.
  float thick = exp(-lip * 14.) * step(.001, fall);
  vec2 at = uv + vec2(0, fall * .8);
  at.x += loose * (.018 * sin(p.y * 9. + time * 5. + drip * 9.) + .05 * thick * snoise(vec2(p * 5.)));
  at.y += loose * .05 * drip * uv.y + .12 * thick;
  vec3 c = old(at);
  c += brand(p.x * .3 + .3) * thick * .5;
  return c + vec3(1) * smoothstep(.012, .004, abs(lip - .018)) * step(.001, fall) * .8;
}
// Slanted slabs rip out sideways, one on each half beat.
vec3 tear(vec2 uv, vec2 p) {
  float lane = p.y + .287 * p.x * .6 + .06 * sin(floor(p.x * 3.));
  float row = floor(lane * 4.), r = rand(vec2(row, SEED));
  float start = floor(r * 4.) / 4. * .75;
  float go = clamp((T - start) / .25, 0., 1.);
  float way = rand(vec2(row, SEED + 3.)) > .5 ? 1. : -1.;
  float slide = go * go * 1.5 * way;
  // It strains before it goes.
  slide += (T < start ? 1. : 0.) * (rand(vec2(row, floor(time * 30.))) - .5) * .05 * smoothstep(0., .2, T);
  float x = uv.x - slide;
  float split = .004 + .03 * go;
  bool gone = x < 0. || x > 1. || go >= 1.;
  vec3 c = gone ? new(uv) : vec3(old(vec2(x + split, uv.y)).r, old(vec2(x, uv.y)).g, old(vec2(x - split, uv.y)).b);
  float rim = way > 0. ? x : 1. - x;
  if (go > 0. && !gone) c += vec3(1, .9, 1) * exp(-rim * 60.) * 1.5;
  if (gone) c *= mix(1.6, 1., smoothstep(0., .25, T - start - .1));
  return c;
}
// Both pictures dissolve in their own trails.
vec3 dissolve(vec2 uv, vec2 p) {
  float n = .5 + .5 * fbm(p * 1.4 + SEED);
  vec3 c = mix(old(uv), new(uv), smoothstep(n - .12, n + .12, T * 1.3 - .15));
  vec2 q = turn(.014 * sin(SEED)) * p * (.982 - .05 * kick) + curl(p * 1.2, time * .15) * .0045;
  float hold = pow(.95 * smoothstep(0., .15, T) * smoothstep(1., .75, T), max(STEPS, .5));
  // The trails keep their colour and fall to black between hits.
  vec3 trail = prev(toUv(q));
  trail = max(mix(vec3(luma(trail)), trail, 1.03) * .992 - .011, 0.);
  return mix(c, max(trail, c * (.45 + .5 * kick)), hold);
}
// The logo flies at the camera, and the new picture is inside it.
vec3 wipe(vec2 uv, vec2 p) {
  float size = .16 * exp(pow(T, 1.35) * 5.);
  // Aim for the middle of a bar, not the gap between two.
  vec2 q = turn(.35 * (1. - T) * (1. - T)) * p / size + vec2(3.5 / 12., 0) * smoothstep(.1, .5, T);
  float d = logoSdf(vec3(q, 0)) * size;
  vec3 mine = logoColor(logoBar);
  float into = smoothstep(.0, .12, T);
  vec2 push = uv + (uv - .5) * -.5 * T * T;
  vec3 outside = old(push) * (1. - .5 * into) + mine * exp(-max(d, 0.) * 9.) * .8 * into;
  vec3 inside = new(mix((uv - .5) * (1.25 - .25 * T) + .5, uv, T));
  float rim = exp(-abs(d) * (90. - 60. * T));
  return mix(outside, inside, smoothstep(.003, -.003, d) * into) + mix(mine, vec3(1), .6) * rim * into * (1. - T * .6);
}

vec3 both(vec2 uv, vec2 p) {
  if (KIND == 1) return melt(uv, p);
  if (KIND == 2) return tear(uv, p);
  if (KIND == 3) return dissolve(uv, p);
  if (KIND == 4) return wipe(uv, p);
  return new(uv);
}
// Four ways to break the picture. They never meet a change of scene.
vec3 broken(vec2 uv, vec2 p) {
  float f = FORCE, tick = floor((1. - f) * 5.);
  if (GLITCH == 1) {
    // Slabs slip, and the colours come apart.
    float row = floor((uv.y + rand(SEED)) * mix(5., 13., rand(SEED + tick)));
    float r = rand(vec2(row, SEED + tick));
    uv.x += r > .4 ? (r - .7) * 1.1 * f : 0.;
    float s = .035 * f;
    return vec3(new(uv + vec2(s, 0)).r, new(uv).g, new(uv - vec2(s, 0)).b);
  }
  if (GLITCH == 2) {
    // Big blocks repeat their neighbours, some in negative.
    vec2 grid = vec2(8, 4.5) * (tick < 2. ? 1. : 2.), cell = floor(uv * grid);
    vec3 r = rand3(vec3(cell, SEED + tick));
    if (r.x > 1. - .55 * f) {
      uv += (floor(r.yz * 5.) - 2.) / grid;
      vec3 c = new(floor(uv * res / 6.) * 6. / res);
      return r.y > .7 ? 1. - c.gbr : c;
    }
    return new(uv);
  }
  if (GLITCH == 3) {
    // The same picture 2 x 2, then 3 x 3, then back.
    float n = tick < 1. ? 2. : tick < 3. ? 3. : 1.;
    vec2 cell = floor(uv * n);
    vec3 c = new(fract(uv * n));
    return mod(cell.x + cell.y, 2.) > .5 && n > 1. ? c.brg * 1.25 : c;
  }
  // The picture rolls, stretched, with a bright bar where it joins.
  float y = fract(uv.y + f * f * 1.6);
  uv.x += .06 * f * sin(uv.y * 40. + time * 60.) * step(.5, rand(vec2(floor(uv.y * 90.), tick)));
  vec3 c = new(vec2(uv.x, y));
  c = mix(c, vec3(new(vec2(uv.x + .02, y)).r, c.g, new(vec2(uv.x - .02, y)).b), f);
  return c + vec3(.8, .9, 1) * smoothstep(.02, 0., min(y, 1. - y)) * f;
}

// The first beat of a drop, the same promise from every scene: the frame goes
// up in light and the picture flies out of it.
vec3 land(vec2 uv, vec2 p, vec3 c) {
  float f = exp(-LAND * 4.) * HARD, a = atan(p.y, p.x);
  vec2 to = (vec2(.5) - uv) * .07 * f;
  vec3 sum = c;
  for (int i = 1; i < 9; i++) sum += new(uv + to * float(i));
  c = mix(c, sum / 6., f);
  float kind = mod(DROP, 3.);
  vec3 hue = screenly(hsv(.62 + .37 * DROP, .985, 1.));
  // Turned inside out, or thrown out in blades.
  if (kind == 1.) c = mix(c, hue * (1.15 - luma(c)), f);
  float blade = kind == 2. ? .72 + .28 * sign(sin(a * 9. + DROP + LAND * 5.)) : 1.;
  vec3 light = mix(hue, vec3(1), exp(-LAND * 9.)) * blade;
  // A front runs out through the flood and leaves the picture behind it.
  float in_ = smoothstep(.25, -.25, length(p) - LAND * 3.2 + .1);
  return 1. - (1. - clamp(c, 0., 1.)) * (1. - light * f * mix(1., .55, in_));
}

out vec4 outColor;
void main() {
  vec2 uv = vUv, p = (vUv * 2. - 1.) * vec2(res.x / res.y, 1.);
  vec3 c = FORCE > 0. ? broken(uv, p) : both(uv, p);
  if (STAMP >= 0.) {
    // In within a third of a beat, two bars of swagger, out through the lens.
    float in_ = exp(-STAMP * 7.), out_ = max(0., STAMP - 3.4) / .6;
    float size = (.46 + .07 * kick) * (1. + 5. * in_) * (1. + 7. * out_ * out_ * out_);
    float shade = smoothstep(0., .25, STAMP) * (1. - out_);
    vec4 mark = logo(p, turnY(.5 * sin(STAMP * 1.6) + 6. * in_) * turnX(-.15), size, CHROME);
    c *= 1. - .6 * shade * smoothstep(1.6, .2, length(p));
    c += brand(p.x * .3 + .4) * exp(-max(logoNear, 0.) * 5.) * shade * (.25 + .6 * kick);
    c = mix(c, screenly(mark.rgb * .45), mark.a * (1. - smoothstep(.6, 1., out_)));
  }
  if (LAND >= 0.) c = land(uv, p, c);
  c *= 1. - DARK;
  // Turned down, the picture changes more slowly and never as far.
  if (SOFT < .999) c = mix(prev(uv), c, 1. - pow(1. - mix(.1, 1., SOFT * SOFT), max(STEPS, .5)));
  outColor = vec4(clamp(c, 0., 1.), 1);
}`;

let made: { age: number; program: Program } | undefined;
function program(gl: WebGL2RenderingContext) {
  if (made?.age !== contextAge())
    made = { age: contextAge(), program: compile(gl, "mixer", mixer) };
  return made.program;
}
export async function prepareMixer() {
  const gl = context()?.gl;
  if (gl) await settle(gl, [program(gl)]);
}

export class Show {
  /** 1 is everything a scene has. Lower is calmer. */
  intensity = 1;
  private runs = new Map<string, Run>();
  private scenes: Record<string, Scene>;
  private adapt: boolean;
  readonly w: number;
  readonly h: number;
  private pair?: [Buffer, Buffer];
  private age = -1;
  private last = NaN;
  private shown?: Buffer;
  private meter = new Meter();

  constructor(
    scenes: Record<string, Scene>,
    w: number,
    h: number,
    adapt = true,
  ) {
    this.scenes = scenes;
    this.w = w;
    this.h = h;
    this.adapt = adapt;
  }

  /** GPU time of the scenes on screen, where the browser can tell. */
  gpuMs = NaN;

  /** Draws the picture for time t (ms). Returns false if the GPU is away. */
  render(t: number, feed: Feed, plan: Plan): boolean {
    if (this.last === t) return !!this.shown;
    const steps = Number.isFinite(this.last)
      ? Math.min(3, ((t - this.last) * 60) / 1000)
      : 1;
    this.last = t;
    this.shown = undefined;
    const c = context();
    if (!c || c.gl.isContextLost()) return false;
    const { gl } = c;
    if (this.age !== contextAge()) this.pair = undefined;
    this.age = contextAge();
    const soft = Math.max(0, Math.min(1, this.intensity));
    if (soft < 1) {
      const { signal: s } = feed,
        k = 0.2 + 0.8 * soft;
      const [kick, snare, hat, drop] = [s.kick, s.snare, s.hat, s.drop];
      feed = {
        ...feed,
        signal: {
          ...s,
          ...{ kick: kick * k, snare: snare * k, hat: hat * k, drop: drop * k },
        },
      };
    }
    const draw = (id: string) => {
      let run = this.runs.get(id);
      if (!run)
        this.runs.set(
          id,
          (run = new Run(this.scenes[id], this.w, this.h, this.adapt)),
        );
      return run.render(t, feed) ? run : undefined;
    };
    const was = plan.from && this.runs.get(plan.from);
    if (was) was.leaving = true;
    const now = this.runs.get(plan.scene);
    if (now) now.leaving = false;
    const run = draw(plan.scene);
    // A machine that already struggles does not draw two scenes at once.
    const from =
      plan.from && !(run && run.scale < 0.6) ? draw(plan.from) : undefined;
    for (const [id, idle] of this.runs)
      if (id !== plan.scene && !(from && id === plan.from)) idle.rest();
    if (!run?.picture) return false;
    this.gpuMs = run.gpuMs + (from?.gpuMs ?? 0);
    // A drop we can see coming: the beat before it sinks, its end is black,
    // and the hit itself lights the whole frame. No scene can miss it.
    const { due, dropAge, drops, on } = feed.signal;
    const dark = due > 0.4 ? (due < 1 ? 0.4 : 0) : due > -0.15 ? 1 : 0,
      land = dropAge < 1.2 && on > 0.5 ? dropAge : -1;
    const mixing =
      !!from?.picture ||
      plan.force > 0 ||
      plan.stamp >= 0 ||
      soft < 1 ||
      dark > 0 ||
      land >= 0;
    if (!mixing) {
      this.free(gl);
      this.shown = run.picture;
      return true;
    }
    if (!this.pair) {
      const make = () =>
        buffer(gl, this.w, this.h, { half: false, wrap: true });
      this.pair = [make(), make()];
      // Trails start from what was on screen a moment ago.
      const first = (from ?? run).picture!;
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, first.fbo);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, this.pair[0].fbo);
      gl.blitFramebuffer(
        ...([0, 0, first.w, first.h, 0, 0, this.w, this.h] as const),
        ...([gl.COLOR_BUFFER_BIT, gl.NEAREST] as const),
      );
    }
    const p = program(gl);
    p.check();
    const own = new Array(16).fill(0);
    [
      ...[from ? plan.kind : 0, plan.mix, plan.glitch, plan.force],
      ...[plan.seed % 977, plan.stamp, soft, steps],
      ...[dark, land, 0.3 + 0.7 * soft, drops % 600],
    ].forEach((v, i) => (own[i] = v));
    gl.disable(gl.BLEND);
    const timed = this.meter.begin(gl, t);
    pass(gl, p, this.pair[1]);
    listenIn(gl, p, this.pair[1], feed, own);
    sample(gl, p, "uPrev", 0, this.pair[0].tex);
    sample(gl, p, "uSim", 1, (from ?? run).picture!.tex);
    sample(gl, p, "uBloom", 2, run.picture.tex);
    triangle(gl);
    if (timed) this.meter.end(gl);
    this.pair.reverse();
    this.shown = this.pair[0];
    return true;
  }

  private free(gl: WebGL2RenderingContext) {
    if (this.pair) drop(gl, ...this.pair);
    this.pair = undefined;
  }
  /** The finished picture on the shared canvas, for one drawImage. */
  present() {
    const c = context();
    return c && this.shown && this.age === contextAge()
      ? present(c.gl, c.canvas, this.shown)
      : undefined;
  }
  dispose() {
    const gl = context()?.gl;
    this.runs.forEach((run) => run.rest());
    if (gl && this.age === contextAge()) this.free(gl);
    this.meter.clear(gl);
    this.pair = this.shown = undefined;
  }
}
