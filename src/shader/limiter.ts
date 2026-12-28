// The one "Limit flashing" switch, applied to the finished picture. Scenes
// never know about it. Off means this file does not run at all.
//
// The picture shown is always the new one, sharp and complete. Only its light
// is held: each of 160 x 90 areas may rise three times in a second, and a
// fourth rise is turned down to just above the last dark until the first is a
// second old. Going dark is never held, so a blackout stays black. A rise only
// counts when a good part of the picture round it rises too, whichever way the
// rest goes, so moving detail is left alone and opposite stripes are not.
// Strong red is softened everywhere and its swings are counted the same way.
import {
  buffer,
  capable,
  compile,
  context,
  contextAge,
  drop,
  floats,
  Meter,
  pass,
  present,
  sample,
  triangle,
  type Buffer,
  type Program,
} from "./engine";
import { CROWD, LEFT, STEPS, SWING } from "./flash-rule";
import { FlashAreas, H as smallH, W as smallW } from "./flash-areas";

const start = `#version 300 es
precision highp float; precision highp sampler2D;
in vec2 vUv;
const float SWING = ${SWING}, CROWD = ${CROWD}, LEFT = ${LEFT};
vec3 light(vec3 c) { return mix(c / 12.92, pow((c + .055) / 1.055, vec3(2.4)), step(.04045, c)); }
vec3 dark(vec3 c) { return mix(c * 12.92, 1.055 * pow(max(c, 0.), vec3(1. / 2.4)) - .055, step(.0031308, c)); }
// WCAG calls red saturated from 80 % of the total. Stay below 72 %.
vec3 soften(vec3 c) {
  float rest = c.g + c.b;
  return c + vec3(0, 1, 1) * max(0., c.r * .39 - rest) * .5;
}
`;
const one = start + "out vec4 o;\n";
// Mean brightness and mean red of each area.
const measure = `${one}
uniform sampler2D uNew; uniform vec2 cell; uniform float raw;
void main() {
  vec2 sum = vec2(0);
  for (int y = 0; y < 4; y++) for (int x = 0; x < 4; x++) {
    vec3 c = texture(uNew, vUv + (vec2(x, y) - 1.5) * .25 * cell).rgb;
    if (raw > .5) {
      c = soften(light(c));
      c.xy = vec2(dot(c, vec3(.2126, .7152, .0722)), max(0., c.r - c.g - c.b));
    }
    sum += c.xy;
  }
  o = vec4(sum / 16., 0, 1);
}`;
// State of an area, one texture for brightness and one for red: the last
// extreme plus one, negative while the last swing went down, then the ages in
// seconds of its last three rises.
// Here: the part of each 5 x 5 areas that is rising, or rose a moment ago.
const flag = `${one}
uniform sampler2D uMean, uWas, uHold, uLight, uRed;
float rising(vec4 s, float want) {
  return s.x < 0. ? step(SWING, want + s.x + 1.) : step(s.y, .05);
}
void main() {
  vec2 sum = vec2(0);
  ivec2 at = ivec2(gl_FragCoord.xy) * 5;
  for (int i = 0; i < 25; i++) {
    ivec2 p = at + ivec2(i % 5, i / 5);
    vec2 want = max(texelFetch(uMean, p, 0).rg, texelFetch(uWas, p, 0).rg * texture(uHold, vUv).r);
    sum += vec2(rising(texelFetch(uLight, p, 0), want.r), rising(texelFetch(uRed, p, 0), want.g));
  }
  o = vec4(sum / 25., 0, 1);
}`;
const crowd = `${one}
uniform sampler2D uFlag;
void main() {
  vec3 sum = vec3(0);
  ivec2 at = ivec2(gl_FragCoord.xy), size = textureSize(uFlag, 0);
  for (int y = -3; y <= 3; y++) for (int x = -5; x <= 5; x++) {
    ivec2 p = at + ivec2(x, y);
    if (p == clamp(p, ivec2(0), size - 1)) sum += vec3(texelFetch(uFlag, p, 0).rg, 1);
  }
  o = vec4(sum.xy / sum.z, 0, 1);
}`;
const decide = `${start}
layout(location = 0) out vec4 lightNow; layout(location = 1) out vec4 redNow; layout(location = 2) out vec4 gain;
uniform sampler2D uMean, uWas, uHold, uLight, uRed, uCrowd; uniform float seconds, fresh, save;
float held;
vec4 step_(vec4 s, float want, float shown, float crowd) {
  if (fresh > .5) return vec4(-want - 1., 9, 9, 9);
  s.yzw = min(s.yzw + seconds, 9.);
  float up = sign(s.x), extreme = abs(s.x) - 1., by = (shown - extreme) * up;
  // Count what was really shown last time, not what was planned.
  if (by > 0.) extreme = shown;
  else if (by < -SWING - .01) {
    up = -up;
    extreme = shown;
    if (up > 0. && crowd > CROWD) s.yzw = vec3(0, s.yz);
  }
  // Areas share their light with the next ones. While one flash is saved for a
  // drop, stay well below a swing, or what leaks over spends it.
  bool spent = (save > .5 ? s.z : s.w) <= 1.02;
  if (up < 0. && spent && crowd > CROWD && want - extreme > SWING) held = min(held, (extreme + SWING * (save > .5 ? .5 : .7)) / want);
  s.x = up * (extreme + 1.);
  return s;
}
void main() {
  ivec2 at = ivec2(gl_FragCoord.xy);
  vec2 want = texelFetch(uMean, at, 0).rg, shown = texelFetch(uWas, at, 0).rg * texture(uHold, vUv).r, many = texture(uCrowd, vUv).rg;
  held = 1.;
  lightNow = step_(texelFetch(uLight, at, 0), want.r, shown.r, many.r);
  redNow = step_(texelFetch(uRed, at, 0), want.g, shown.g, many.g);
  gain = vec4(held);
}`;
// For each step of turning down: the part of each 5 x 5 areas that would
// still flash.
const still = `${start}
layout(location = 0) out vec4 a; layout(location = 1) out vec4 b;
uniform sampler2D uGain;
void main() {
  a = b = vec4(0);
  for (int i = 0; i < 25; i++) {
    float may = texelFetch(uGain, ivec2(gl_FragCoord.xy) * 5 + ivec2(i % 5, i / 5), 0).r + .001;
    a += step(may, vec4(${STEPS.slice(0, 4).join(", ")})) / 25.;
    b += step(may, vec4(${STEPS.slice(4).join(", ")})) / 25.;
  }
}`;
// Turn a patch down only until too little of it is left to be a flash. The
// patch is the one that crowd looks at, so what is near a strobe goes with it.
const choose = `${one}
uniform sampler2D uA, uB;
void main() {
  vec4 a = vec4(0), b = vec4(0);
  float n = 0.;
  ivec2 at = ivec2(gl_FragCoord.xy), size = textureSize(uA, 0);
  for (int y = -3; y <= 3; y++) for (int x = -5; x <= 5; x++) {
    ivec2 p = at + ivec2(x, y);
    if (p != clamp(p, ivec2(0), size - 1)) continue;
    a += texelFetch(uA, p, 0); b += texelFetch(uB, p, 0); n++;
  }
  a /= n; b /= n;
  const vec4 A = vec4(${STEPS.slice(0, 4).join(", ")}), B = vec4(${STEPS.slice(4).join(", ")});
  float show = ${STEPS.at(-1)};
  for (int i = 3; i >= 0; i--) if (b[i] < LEFT) show = B[i];
  for (int i = 3; i >= 0; i--) if (a[i] < LEFT) show = A[i];
  o = vec4(show);
}`;
const spread = `${one}
uniform sampler2D uChosen;
void main() {
  float sum = 0.;
  ivec2 last = textureSize(uChosen, 0) - 1;
  for (int y = -2; y <= 2; y++) for (int x = -2; x <= 2; x++)
    sum += texelFetch(uChosen, clamp(ivec2(gl_FragCoord.xy) + ivec2(x, y), ivec2(0), last), 0).r * float((3 - abs(x)) * (3 - abs(y)));
  o = vec4(sum / 81.);
}`;
const apply = `${one}
uniform sampler2D uNew, uHold;
void main() { o = vec4(dark(soften(light(texture(uNew, vUv).rgb)) * texture(uHold, vUv).r), 1); }`;
const code = { measure, flag, crowd, decide, still, choose, spread, apply };

const W = 160,
  H = 90;
type Pair = [Buffer, Buffer];
type Built = {
  age: number;
  w: number;
  h: number;
  programs: Record<keyof typeof code, Program>;
  source: Buffer;
  out: Buffer;
  mid: Buffer;
  mean: Pair;
  light: Pair;
  red: Pair;
  gain: Pair;
  flag: Buffer;
  crowd: Buffer;
  still: Pair;
  chosen: Buffer;
  hold: Buffer;
};

// Only the textures and the exposure history depend on the frame size.
// Resizing a monitor must not compile every safety pass again.
let shared: { age: number; programs: Built["programs"] } | undefined;
function limiterPrograms(gl: WebGL2RenderingContext) {
  const age = contextAge();
  if (shared?.age !== age) {
    const programs = Object.fromEntries(
      Object.entries(code).map(([k, v]) => [k, compile(gl, "limiter", v)]),
    ) as Built["programs"];
    shared = { age, programs };
  }
  return shared.programs;
}

export class FlashLimiter {
  private built?: Built;
  private last = NaN;
  /** For tests: false works without the graphics card. */
  private fast?: boolean;
  private meter = new Meter();
  private slow?: {
    areas: FlashAreas;
    small: OffscreenCanvasRenderingContext2D;
  };

  constructor(fast?: boolean) {
    this.fast = fast;
  }

  private build(gl: WebGL2RenderingContext, w: number, h: number) {
    const old = this.built;
    if (old?.age === contextAge() && old.w === w && old.h === h) return old;
    this.reset();
    const fine = (): Pair => [buffer(gl, W, H), buffer(gl, W, H)];
    const coarse = () => buffer(gl, W / 5, H / 5);
    const [light, red, gain] = [fine(), fine(), fine()],
      still: Pair = [coarse(), coarse()];
    /** Passes that write several textures at once. */
    const join = (first: Buffer, ...more: Buffer[]) => {
      gl.bindFramebuffer(gl.FRAMEBUFFER, first.fbo);
      more.forEach(({ tex }, k) =>
        gl.framebufferTexture2D(
          ...([gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1 + k] as const),
          ...([gl.TEXTURE_2D, tex, 0] as const),
        ),
      );
      gl.drawBuffers([first, ...more].map((_, k) => gl.COLOR_ATTACHMENT0 + k));
    };
    light.forEach((b, i) => join(b, red[i], gain[i]));
    join(...still);
    return (this.built = {
      ...{ age: contextAge(), w, h },
      programs: limiterPrograms(gl),
      source: buffer(gl, w, h, { half: false }),
      out: buffer(gl, w, h, { half: false }),
      ...{
        mid: buffer(gl, W * 2, H * 2),
        mean: fine(),
        light,
        red,
        gain,
        still,
      },
      ...{ flag: coarse(), crowd: coarse(), chosen: coarse(), hold: coarse() },
    });
  }

  /**
   * Limits the picture on `canvas` in place. `save` keeps one flash back for a
   * drop that is about to land.
   */
  limit(
    ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
    t: number,
    save = false,
  ) {
    const { canvas } = ctx,
      { width: w, height: h } = canvas;
    const fresh = !(t >= this.last);
    const seconds = fresh ? 0 : Math.min(1, (t - this.last) / 1000);
    this.last = t;
    ctx.save();
    ctx.resetTransform();
    ctx.globalAlpha = 1;
    const c = (this.fast ?? capable()) ? context() : undefined;
    if (c && !c.gl.isContextLost() && floats(c.gl)) {
      this.slow = undefined;
      const made = this.draw(c.gl, c.canvas, canvas, t, seconds, fresh, save);
      ctx.drawImage(
        ...([made.canvas, 0, made.y, made.w, made.h, 0, 0, w, h] as const),
      );
    } else this.limitSlowly(ctx, seconds, save);
    ctx.restore();
  }

  private draw(
    gl: WebGL2RenderingContext,
    onto: HTMLCanvasElement,
    from: HTMLCanvasElement | OffscreenCanvas,
    t: number,
    seconds: number,
    fresh: boolean,
    save: boolean,
  ) {
    const had = this.built;
    const b = this.build(gl, from.width, from.height);
    fresh ||= b !== had;
    this.last = t;
    const { programs } = b;
    Object.values(programs).forEach((p) => p.check());
    gl.disable(gl.BLEND);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, b.source.tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.texSubImage2D(
      ...([gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, from] as const),
    );
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    const timed = this.meter.begin(gl, t);
    const run = (
      p: Program,
      into: Buffer,
      textures: Record<string, Buffer>,
      numbers: Record<string, number> = {},
    ) => {
      pass(gl, p, into);
      Object.entries(textures).forEach(([name, { tex }], i) =>
        sample(gl, p, name, i, tex),
      );
      for (const [name, v] of Object.entries(numbers))
        gl.uniform1f(p.at(name), v);
      triangle(gl);
    };
    b.mean.reverse();
    for (const [into, uNew, raw] of [
      [b.mid, b.source, 1],
      [b.mean[0], b.mid, 0],
    ] as const) {
      pass(gl, programs.measure, into);
      gl.uniform2f(programs.measure.at("cell"), 1 / into.w, 1 / into.h);
      run(programs.measure, into, { uNew }, { raw });
    }
    const uMean = b.mean[0],
      [uLight, uRed] = [b.light[0], b.red[0]];
    const past = { uMean, uLight, uRed, uWas: b.mean[1], uHold: b.hold };
    run(programs.flag, b.flag, past);
    run(programs.crowd, b.crowd, { uFlag: b.flag });
    run(
      programs.decide,
      b.light[1],
      { ...past, uCrowd: b.crowd },
      { seconds, fresh: fresh ? 1 : 0, save: save ? 1 : 0 },
    );
    for (const pair of [b.light, b.red, b.gain]) pair.reverse();
    run(programs.still, b.still[0], { uGain: b.gain[0] });
    run(programs.choose, b.chosen, { uA: b.still[0], uB: b.still[1] });
    run(programs.spread, b.hold, { uChosen: b.chosen });
    run(programs.apply, b.out, { uNew: b.source, uHold: b.hold });
    if (timed) this.meter.end(gl);
    return present(gl, onto, b.out);
  }

  /** The same rule on a small copy, multiplied over the picture. */
  private limitSlowly(
    ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
    seconds: number,
    save: boolean,
  ) {
    this.slow ??= {
      areas: new FlashAreas(),
      small: new OffscreenCanvas(smallW, smallH).getContext("2d", {
        willReadFrequently: true,
      })!,
    };
    const { areas, small } = this.slow,
      { width: w, height: h } = ctx.canvas;
    small.imageSmoothingQuality = "medium";
    small.drawImage(ctx.canvas, 0, 0, smallW, smallH);
    const image = small.getImageData(0, 0, smallW, smallH);
    areas.step(image.data, seconds, save);
    const lay = (
      how: GlobalCompositeOperation,
      from: Float32Array,
      idle: number,
      red: number,
    ) => {
      if (from.every((v) => Math.abs(v - idle) < 0.002)) return;
      from.forEach((v, i) => {
        // Canvas works on screen colours, not on light.
        const c = Math.floor(255 * v ** (1 / 2.2));
        image.data.set([red < 0 ? c : red, c, c, 255], i * 4);
      });
      small.putImageData(image, 0, 0);
      ctx.globalCompositeOperation = how;
      ctx.drawImage(small.canvas, 0, 0, w, h);
    };
    lay("lighter", areas.lift, 0, 0);
    lay("multiply", areas.gain, 1, -1);
  }

  /** Forget everything, so turning it back on starts clean. */
  reset() {
    const gl = context()?.gl,
      b = this.built;
    if (gl && b?.age === contextAge()) {
      const { source, out, mid, flag, crowd, chosen, hold } = b;
      drop(gl, source, out, mid, flag, crowd, chosen, hold);
      drop(gl, ...b.mean, ...b.light, ...b.red, ...b.gain, ...b.still);
    }
    this.meter.clear(gl);
    this.built = this.slow = undefined;
    this.last = NaN;
  }
}
