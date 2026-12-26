// Runs shader scenes on one WebGL 2 context: sim, warp and draw into a
// half-float picture that feeds back on itself, then bloom and the show pass.
// Works from signals only, so a recorded take renders the same every time.
import { head, library, passed, vertex } from "./glsl";
import type { Scene } from "./scene";
import { selectaInk, type Mark, type Wear } from "./mark";
import type { Room } from "./body";
import type { Feed } from "./signals";

type GL = WebGL2RenderingContext;
export type Buffer = { tex: WebGLTexture; fbo: WebGLFramebuffer } & Size;
type Size = { w: number; h: number };

/** The shared context. Contexts are scarce, and OBS keeps the page open. */
let shared: { gl: GL; canvas: HTMLCanvasElement } | null | undefined;
let generation = 0,
  able: boolean | undefined;
export function context() {
  if (shared !== undefined) return shared ?? undefined;
  const canvas = document.createElement("canvas");
  const gl = canvas.getContext("webgl2", {
    alpha: false,
    antialias: false,
    depth: false,
    powerPreference: "high-performance",
    preserveDrawingBuffer: false,
  });
  shared = null;
  if (!gl) return;
  canvas.addEventListener("webglcontextlost", (e) => e.preventDefault());
  // Everything made on the old context is void. Runs rebuild themselves.
  canvas.addEventListener("webglcontextrestored", () => generation++);
  shared = { gl, canvas };
  return shared;
}
export const contextAge = () => generation;

const software = /SwiftShader|Basic Render|llvmpipe/i;
let retryAt = 0,
  wait = 30_000;
/**
 * Whether a real graphics card draws here. One that was busy or full when the
 * page opened gets another chance: after 30 seconds, then half as often each
 * time, because asking holds the page up for a moment.
 */
export function capable() {
  const now = performance.now();
  if (able === false && now > retryAt) {
    shared?.gl.getExtension("WEBGL_lose_context")?.loseContext();
    shared = able = undefined;
    generation++;
  }
  if (able !== undefined) return able;
  const gl = context()?.gl,
    info = gl?.getExtension("WEBGL_debug_renderer_info");
  able =
    !!gl &&
    !(info && software.test(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)));
  if (!able) {
    retryAt = now + wait;
    wait = Math.min(wait * 2, 600_000);
  }
  return able;
}

const formats = new WeakMap<GL, { age: number; float: boolean }>();
/** Half-float where the GPU can draw to it, else eight bits. */
export function floats(gl: GL) {
  let known = formats.get(gl);
  if (known?.age !== generation) {
    const float = !!(
      gl.getExtension("EXT_color_buffer_float") ??
      gl.getExtension("EXT_color_buffer_half_float")
    );
    formats.set(gl, (known = { age: generation, float }));
  }
  return known.float;
}

export function buffer(
  gl: GL,
  w: number,
  h: number,
  { half = true, near = false, wrap = false } = {},
): Buffer {
  const tex = gl.createTexture()!,
    fbo = gl.createFramebuffer()!;
  gl.bindTexture(gl.TEXTURE_2D, tex);
  const type = half && floats(gl) ? gl.RGBA16F : gl.RGBA8;
  gl.texStorage2D(gl.TEXTURE_2D, 1, type, w, h);
  const filter = near ? gl.NEAREST : gl.LINEAR,
    edge = wrap ? gl.MIRRORED_REPEAT : gl.CLAMP_TO_EDGE;
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, edge);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, edge);
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  gl.framebufferTexture2D(
    ...([gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D] as const),
    ...([tex, 0] as const),
  );
  gl.clearColor(0, 0, 0, 0);
  gl.clear(gl.COLOR_BUFFER_BIT);
  return { tex, fbo, w, h };
}
export function drop(gl: GL, ...buffers: (Buffer | undefined)[]) {
  for (const b of buffers)
    if (b) {
      gl.deleteTexture(b.tex);
      gl.deleteFramebuffer(b.fbo);
    }
}

export type Program = {
  program: WebGLProgram;
  at: (name: string) => WebGLUniformLocation | null;
  check: () => void;
};
/** Starts compiling. Call check() once ready, or at once to wait for it. */
export function compile(gl: GL, label: string, fragment: string): Program {
  const program = gl.createProgram()!;
  const shaders = (
    [
      [gl.VERTEX_SHADER, vertex],
      [gl.FRAGMENT_SHADER, fragment],
    ] as const
  ).map(([type, source]) => {
    const shader = gl.createShader(type)!;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    return shader;
  });
  gl.linkProgram(program);
  const places = new Map<string, WebGLUniformLocation | null>();
  let checked = false;
  return {
    program,
    at(name) {
      if (!places.has(name))
        places.set(name, gl.getUniformLocation(program, name));
      return places.get(name)!;
    },
    check() {
      if (checked) return;
      checked = true;
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
        if (gl.isContextLost()) return;
        const log =
          shaders.map((s) => gl.getShaderInfoLog(s)).find((l) => l?.trim()) ??
          gl.getProgramInfoLog(program);
        throw Error(label + ": " + log);
      }
      shaders.forEach((s) => gl.deleteShader(s));
    },
  };
}
export function pass(gl: GL, p: Program, into: Buffer | null, size?: Size) {
  gl.bindFramebuffer(gl.FRAMEBUFFER, into?.fbo ?? null);
  gl.viewport(0, 0, (into ?? size)!.w, (into ?? size)!.h);
  gl.useProgram(p.program);
}
export function sample(
  gl: GL,
  p: Program,
  name: string,
  unit: number,
  tex: WebGLTexture,
) {
  gl.activeTexture(gl.TEXTURE0 + unit);
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.uniform1i(p.at(name), unit);
}
export const triangle = (gl: GL) => gl.drawArrays(gl.TRIANGLES, 0, 3);

const main = (body: string) => `
out vec4 outColor;
void main() {
  vec2 p = (vUv * 2. - 1.) * vec2(res.x / res.y, 1.);
  ${body}
}`;
const defaults = {
  warp: "vec3 warp(vec2 uv, vec2 p) { return prev(uv) * .9; }",
  show: (bloom: number) =>
    `vec3 show(vec2 uv, vec2 p) { return prev(uv) + blur(uv) * ${bloom.toFixed(3)}; }`,
};
// Bright parts keep their hue and roll off to white instead of clipping.
const finish = `
vec3 screen(vec3 c) {
  c = max(c, 0.);
  float top = max(c.r, max(c.g, c.b));
  float held = top < .6 ? top : .6 + .4 * (1. - exp(-(top - .6) / .4));
  c *= held / max(top, 1e-5);
  c = mix(c, vec3(held), smoothstep(1., 6., top) * .8);
  c = mix(12.92 * c, 1.055 * pow(c, vec3(1. / 2.4)) - .055, step(.0031308, c));
  // Half a step of noise hides banding in dark fades.
  return c + (rand3(vec3(gl_FragCoord.xy, fract(time) * 977.)) - .5) / 255.;
}`;
export function sources(s: Scene) {
  const start = head + library + (s.common ?? "") + "\n#line 1\n";
  const isBad = "any(isnan(c)) || any(isinf(c))";
  return {
    sim: s.sim && start + s.sim + main("outColor = sim(vUv, p);"),
    // One bad pixel would otherwise feed back until it filled the screen.
    warp:
      start +
      (s.warp ?? defaults.warp) +
      main(
        `vec3 c = warp(vUv, p); outColor = vec4(${isBad} ? vec3(0) : clamp(c, 0., 60.), 1);`,
      ),
    draw:
      start +
      s.draw +
      main(
        `vec4 c = draw(vUv, p); outColor = ${isBad} ? vec4(0) : clamp(c, 0., 60.);`,
      ),
    show:
      start +
      (s.show ?? defaults.show(s.bloom ?? 0.6)) +
      finish +
      main("outColor = vec4(screen(show(vUv, p)), 1);"),
  };
}
const plain = "#version 300 es\nprecision highp float;\nin vec2 vUv;\n";
const shrink = `${plain}uniform sampler2D uFrom; uniform vec2 px; uniform float cut; out vec4 o;
void main() {
  // Four soft taps; the first level also drops what is not bright.
  vec3 c = (texture(uFrom, vUv + px * vec2(-1, -1)).rgb + texture(uFrom, vUv + px * vec2(1, -1)).rgb +
            texture(uFrom, vUv + px * vec2(-1, 1)).rgb + texture(uFrom, vUv + px).rgb) * .25;
  float top = max(c.r, max(c.g, c.b));
  o = vec4(min(c * (cut > 0. ? smoothstep(cut * .3, cut * 1.6, top) * .4 : 1.), 12.), 1);
}`;
const grow = `${plain}uniform sampler2D uFrom; uniform vec2 px; out vec4 o;
void main() {
  vec3 c = texture(uFrom, vUv).rgb * 4.;
  for (int i = 0; i < 4; i++) {
    vec2 d = i < 2 ? vec2(i * 2 - 1, 0) : vec2(0, i * 2 - 5);
    c += texture(uFrom, vUv + px * d * 1.5).rgb * 2. + texture(uFrom, vUv + px * (d + d.yx) * 1.).rgb;
  }
  o = vec4(c / 16. * .7, 1);
}`;

type Programs = {
  age: number;
  /** Compiled and checked, so drawing it holds nothing up. */
  ready: boolean;
  scene: Record<"warp" | "draw" | "show", Program> & { sim?: Program };
  shrink: Program;
  grow: Program;
};
// Compiling can take seconds. Every run of a scene shares one set, and it
// stays for the life of the page.
const compiled = new WeakMap<Scene, Programs>();
function programsOf(gl: GL, scene: Scene): Programs {
  const old = compiled.get(scene);
  if (old?.age === generation) return old;
  const code = sources(scene),
    { name } = scene;
  const made = {
    age: generation,
    ready: false,
    scene: {
      sim: code.sim ? compile(gl, name + " sim", code.sim) : undefined,
      warp: compile(gl, name + " warp", code.warp),
      draw: compile(gl, name + " draw", code.draw),
      show: compile(gl, name + " show", code.show),
    },
    shrink: compile(gl, "bloom", shrink),
    grow: compile(gl, "bloom", grow),
  };
  compiled.set(scene, made);
  return made;
}
export const isReady = (scene: Scene) => {
  const p = compiled.get(scene);
  return p?.age === generation && p.ready;
};

/** Waits for programs without holding up the page. Throws if one is broken. */
export async function settle(gl: GL, all: Program[]) {
  const parallel = gl.getExtension("KHR_parallel_shader_compile");
  if (parallel)
    while (
      !gl.isContextLost() &&
      !all.every((p) =>
        gl.getProgramParameter(p.program, parallel.COMPLETION_STATUS_KHR),
      )
    )
      await new Promise((done) => setTimeout(done, 15));
  all.forEach((p) => p.check());
}
export async function prepare(scene: Scene) {
  const c = context();
  if (!c) throw Error("Shader scenes need WebGL 2.");
  const p = programsOf(c.gl, scene);
  const { sim, warp, draw, show } = p.scene;
  await settle(
    c.gl,
    [sim, warp, draw, show, p.shrink, p.grow].filter((x) => !!x),
  );
  p.ready = !c.gl.isContextLost();
}

// The sound as textures, shared by every run that hears the same feed. A
// scene that comes in mid-set therefore knows the last four seconds.
type Ears = {
  age: number;
  levels: WebGLTexture;
  wave: WebGLTexture;
  past: WebGLTexture;
  head: number;
  from: number;
  last: number;
};
const PAST = 256;
const heard = new WeakMap<Float32Array, Ears>();
function earsOf(gl: GL, feed: Feed, t: number) {
  let e = heard.get(feed.spectrum);
  if (e?.age !== generation) {
    const texture = (w: number, h: number, wrap: number) => {
      const tex = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.R16F, w, h);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap);
      return tex;
    };
    e = {
      age: generation,
      levels: texture(64, 2, gl.CLAMP_TO_EDGE),
      wave: texture(256, 1, gl.CLAMP_TO_EDGE),
      past: texture(64, PAST, gl.REPEAT),
      ...{ head: 0, from: t - 1000 / 60, last: NaN },
    };
    heard.set(feed.spectrum, e);
  }
  if (e.last === t) return e;
  e.last = t;
  const upload = (
    tex: WebGLTexture,
    y: number,
    w: number,
    data: Float32Array,
  ) => {
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texSubImage2D(
      ...([gl.TEXTURE_2D, 0, 0, y, w, 1] as const),
      ...([gl.RED, gl.FLOAT, data] as const),
    );
  };
  gl.activeTexture(gl.TEXTURE0);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  upload(e.levels, 0, 64, feed.spectrum);
  upload(e.levels, 1, 64, feed.slow);
  upload(e.wave, 0, 256, feed.wave);
  // Sixty rows a second at any frame rate, and none for a long pause.
  let rows = Math.round(((t - e.from) * 60) / 1000);
  if (rows < 0 || rows > 6) {
    e.from = t;
    rows = 1;
  } else e.from += (rows * 1000) / 60;
  for (; rows > 0; rows--) upload(e.past, e.head++ % PAST, 64, feed.spectrum);
  return e;
}
// The DJ's own logo, once for the page. Scenes wear it when the feed says so.
let mine: Mark | undefined,
  wear: Wear = "selecta",
  worn: { mark?: Mark; age: number; far: WebGLTexture; paint: WebGLTexture };
export const setMark = (mark: Mark | undefined, which: Wear) => {
  mine = mark;
  wear = which;
};
/** Both take turns, a phrase each, and a drop brings on the other one. */
export const wearsOwn = ({ phraseIndex, drops }: Feed["signal"]) =>
  !!mine &&
  (wear === "yours" || (wear === "both" && (phraseIndex + drops) % 2 === 1));
/** The colours of light of the logo a scene wears. */
export const inkOf = (own?: boolean) => (own && mine?.ink) || selectaInk;
function markOf(gl: GL) {
  if (worn?.age === generation && worn.mark === mine) return worn;
  if (worn?.age === generation) {
    gl.deleteTexture(worn.far);
    gl.deleteTexture(worn.paint);
  }
  const { w, h } = mine ?? { w: 1, h: 1 };
  gl.activeTexture(gl.TEXTURE0);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  const texture = (
    format: number,
    kind: number,
    type: number,
    data: ArrayBufferView,
  ) => {
    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texStorage2D(gl.TEXTURE_2D, 1, format, w, h);
    gl.texSubImage2D(
      ...([gl.TEXTURE_2D, 0, 0, 0, w, h, kind, type, data] as const),
    );
    for (const side of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER])
      gl.texParameteri(gl.TEXTURE_2D, side, gl.LINEAR);
    for (const way of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T])
      gl.texParameteri(gl.TEXTURE_2D, way, gl.CLAMP_TO_EDGE);
    return tex;
  };
  return (worn = {
    ...{ mark: mine, age: generation },
    far: texture(gl.R16F, gl.RED, gl.FLOAT, mine?.far ?? new Float32Array(1)),
    paint: texture(
      gl.SRGB8_ALPHA8,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      mine?.paint ?? new Uint8Array(4),
    ),
  });
}
const still = new Float32Array([0, 0, 0.8, 0, 0, 0, 0, 0]);
/** Hands a program everything a scene can hear and wear. Uses units 3 to 7. */
export function listenIn(
  gl: GL,
  p: Program,
  into: Size,
  feed: Feed,
  own: number[],
) {
  const e = heard.get(feed.spectrum)!;
  gl.uniform2f(p.at("res"), into.w, into.h);
  for (const key of passed) gl.uniform1f(p.at(key), feed.signal[key]);
  gl.uniform4fv(p.at("uBars"), feed.bars);
  gl.uniform3fv(p.at("uTint"), feed.tints);
  const { pair, lean } = feed.signal;
  gl.uniform3f(p.at("uPair"), pair, lean, feed.close ?? 0);
  gl.uniform3fv(p.at("uSide"), feed.sides);
  gl.uniform1fv(p.at("own"), own);
  gl.uniform1f(p.at("uPastHead"), (e.head - 0.5) / PAST);
  sample(gl, p, "uLevels", 3, e.levels);
  sample(gl, p, "uWave", 4, e.wave);
  sample(gl, p, "uPast", 5, e.past);
  const { far, paint } = markOf(gl),
    mark = feed.own ? mine : undefined;
  sample(gl, p, "uMark", 6, far);
  sample(gl, p, "uPaint", 7, paint);
  gl.uniform4f(
    p.at("uMarkBox"),
    ...(mark?.box ?? [1, 1]),
    mark?.bevel ?? 0,
    +!!mark,
  );
  // The Selecta mark is aimed at through the middle of its third bar.
  gl.uniform4f(
    p.at("uMarkFit"),
    ...(mark?.half ?? [1.33, 1]),
    ...(mark?.aim ?? [3.5 / 12, 0]),
  );
  gl.uniform3fv(p.at("uInk"), inkOf(feed.own).flat());
  const body = feed.body ?? still;
  gl.uniform4fv(p.at("uBody"), body.subarray(0, 4));
  gl.uniform4fv(p.at("uBodyLook"), body.subarray(4, 8));
}
/** Half the picture's width, and half the worn logo's size when it fills it.
 * The same sums as bodyScale() in glsl.ts. */
export function roomOf(aspect: number, own?: boolean): Room {
  const [w, h] = (own && mine?.half) || [1.33, 1],
    fit = Math.min((aspect * 0.92) / w, 0.82 / h);
  return [aspect, w * fit, h * fit];
}

/** GPU time of one piece of work, smoothed, where the browser can tell. */
export class Meter {
  ms = NaN;
  private age = -1;
  private waiting: WebGLQuery[] = [];
  private ext?: { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number } | null;
  begin(gl: GL, t: number) {
    if (this.age !== generation) {
      this.waiting = [];
      this.age = generation;
      this.ext = gl.getExtension("EXT_disjoint_timer_query_webgl2");
    }
    const { ext, waiting } = this;
    if (!ext) return false;
    meters.set(this, t);
    while (
      waiting.length &&
      gl.getQueryParameter(waiting[0], gl.QUERY_RESULT_AVAILABLE)
    ) {
      const q = waiting.shift()!;
      const ms = gl.getQueryParameter(q, gl.QUERY_RESULT) / 1e6;
      gl.deleteQuery(q);
      if (gl.getParameter(ext.GPU_DISJOINT_EXT)) continue;
      this.ms = Number.isFinite(this.ms) ? this.ms + (ms - this.ms) * 0.05 : ms;
    }
    if (waiting.length > 8) return false;
    const q = gl.createQuery()!;
    waiting.push(q);
    gl.beginQuery(ext.TIME_ELAPSED_EXT, q);
    return true;
  }
  end(gl: GL) {
    gl.endQuery(this.ext!.TIME_ELAPSED_EXT);
  }
  clear(gl?: GL) {
    if (gl && this.age === generation)
      this.waiting.forEach((q) => gl.deleteQuery(q));
    this.waiting = [];
    meters.delete(this);
  }
}
// Everything drawn on the page shares one GPU, so it shares one budget: half
// of the time between two pictures. Orbit draws two shows, and a change of
// scene draws two scenes in each.
const meters = new Map<Meter, number>();
const runs = new Map<Run, number>();
/** How long the page has been over its budget, in ms. */
export const strained = (t: number) => Math.max(0, t - over);
let pace = 1000 / 60,
  paced = NaN,
  over = Infinity,
  under = Infinity;
function balance(t: number) {
  if (t === paced) return;
  const gap = t - paced;
  if (gap > 0 && gap < 200) pace += (gap - pace) * 0.03;
  paced = t;
  let total = 0;
  for (const [meter, at] of meters)
    if (Math.abs(t - at) > 100) meters.delete(meter);
    else total += meter.ms;
  for (const [run, at] of runs) if (Math.abs(t - at) > 100) runs.delete(run);
  // Not every meter has an answer yet.
  if (!Number.isFinite(total)) return;
  const budget = Math.min(16, pace / 2);
  over = total > budget ? Math.min(over, t) : Infinity;
  under = total < budget * 0.4 ? Math.min(under, t) : Infinity;
  // Over it for a second: fewer pixels, by as much as it needs. With plenty
  // to spare for twenty, a little sharper again.
  const by =
    t - over > 1000
      ? Math.max(0.5, Math.sqrt((budget * 0.9) / total))
      : t - under > 20_000
        ? 1.25
        : 1;
  if (by === 1) return;
  over = under = Infinity;
  for (const run of runs.keys()) run.resize(by);
}

/** One scene at one size, with its own memory of what it drew. */
export class Run {
  private age = -1;
  private front?: Buffer;
  private back?: Buffer;
  private sims?: [Buffer, Buffer];
  private bloom: Buffer[] = [];
  private out?: Buffer;
  private mem: Record<string, number> = {};
  /** What the scene's own code last said. */
  own: number[] = new Array(16).fill(0);
  private last = NaN;
  private owed = 0;
  private meter = new Meter();
  /** Size of the working picture against the output. */
  scale = 1;
  /** On its way out: the eye is on the scene coming in, so spend less here. */
  leaving = false;
  private scene: Scene;
  readonly w: number;
  readonly h: number;
  /** Lower the resolution by itself when the GPU cannot keep up. */
  private adapt: boolean;
  /** Width of the working picture, 0 while it rests. For tests. */
  get width() {
    return this.age === generation ? (this.front?.w ?? 0) : 0;
  }
  /** Smoothed GPU time of a picture, where the browser can tell. */
  get gpuMs() {
    return this.meter.ms;
  }

  constructor(scene: Scene, w: number, h: number, adapt = true) {
    this.scene = scene;
    this.w = w;
    this.h = h;
    this.adapt = adapt;
  }

  private size(gl: GL) {
    const scale = this.scale * (this.leaving && this.adapt ? 0.6 : 1);
    const w = Math.max(16, Math.round(this.w * scale)),
      h = Math.max(16, Math.round(this.h * scale));
    if (this.front?.w === w && this.front.h === h) return;
    const old = this.front;
    const next = buffer(gl, w, h, { wrap: true });
    if (old) {
      // Keep the picture through a change of resolution.
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, old.fbo);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, next.fbo);
      gl.blitFramebuffer(
        ...([0, 0, old.w, old.h, 0, 0, w, h] as const),
        ...([gl.COLOR_BUFFER_BIT, gl.LINEAR] as const),
      );
    }
    drop(gl, old, this.back, ...this.bloom);
    this.front = next;
    this.back = buffer(gl, w, h, { wrap: true });
    this.bloom = [];
    for (let i = 0, d = 2; i < 6 && h / d >= 8; i++, d *= 2)
      this.bloom.push(buffer(gl, Math.ceil(w / d), Math.ceil(h / d)));
    this.out ??= buffer(gl, this.w, this.h, { half: false, wrap: true });
    if (this.scene.sim && !this.sims) {
      const [sw, sh] = this.scene.simSize ?? [256, 144];
      const make = () => buffer(gl, sw, sh, { wrap: true });
      this.sims = [make(), make()];
    }
  }

  private set(gl: GL, p: Program, into: Buffer, feed: Feed, own: number[]) {
    p.check();
    pass(gl, p, into);
    listenIn(gl, p, into, feed, own);
    sample(gl, p, "uPrev", 0, this.front!.tex);
    sample(gl, p, "uSim", 1, (this.sims?.[0] ?? this.front!).tex);
    sample(gl, p, "uBloom", 2, this.bloom[0].tex);
  }

  /** Draws the picture for time t (ms). Returns false if the GPU is away. */
  render(t: number, feed: Feed) {
    const c = context();
    if (!c || c.gl.isContextLost()) return false;
    const { gl } = c;
    const b = programsOf(gl, this.scene);
    if (this.age !== generation) this.forget();
    this.age = generation;
    this.size(gl);
    if (this.last === t) return true;
    // Scenes move in steps of a sixtieth, so 30 and 60 fps look the same.
    const passedMs = Number.isFinite(this.last) ? t - this.last : 1000 / 60;
    this.last = t;
    this.owed += Math.max(0, Math.min(100, passedMs)) / (1000 / 60);
    const steps = Math.min(3, Math.round(this.owed));
    this.owed = Math.max(-0.5, Math.min(0.5, this.owed - steps));
    const own = new Array(16).fill(0);
    this.scene.each?.(feed, this.mem).forEach((v, i) => (own[i] = v));
    this.own = own;

    if (this.adapt) {
      runs.set(this, t);
      balance(t);
    }
    const timed = this.meter.begin(gl, t);
    gl.disable(gl.BLEND);
    earsOf(gl, feed, t);

    for (let i = 0; i < steps; i++) {
      if (b.scene.sim && this.sims) {
        this.set(gl, b.scene.sim, this.sims[1], feed, own);
        triangle(gl);
        this.sims.reverse();
      }
      this.set(gl, b.scene.warp, this.back!, feed, own);
      triangle(gl);
      gl.enable(gl.BLEND);
      gl.blendFuncSeparate(gl.ONE, gl.ONE_MINUS_SRC_ALPHA, gl.ZERO, gl.ONE);
      this.set(gl, b.scene.draw, this.back!, feed, own);
      triangle(gl);
      gl.disable(gl.BLEND);
      [this.front, this.back] = [this.back, this.front];
    }

    // Bloom: halve down, then add back up through the same buffers.
    const levels = this.bloom;
    levels.forEach((into, i) => {
      const from = i ? levels[i - 1] : this.front!;
      pass(gl, b.shrink, into);
      sample(gl, b.shrink, "uFrom", 0, from.tex);
      gl.uniform2f(b.shrink.at("px"), 1 / from.w, 1 / from.h);
      gl.uniform1f(b.shrink.at("cut"), i ? 0 : 0.5);
      triangle(gl);
    });
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    for (let i = levels.length - 1; i > 0; i--) {
      pass(gl, b.grow, levels[i - 1]);
      sample(gl, b.grow, "uFrom", 0, levels[i].tex);
      gl.uniform2f(b.grow.at("px"), 1 / levels[i].w, 1 / levels[i].h);
      triangle(gl);
    }
    gl.disable(gl.BLEND);
    this.set(gl, b.scene.show, this.out!, feed, own);
    triangle(gl);
    if (timed) this.meter.end(gl);
    return true;
  }

  /** Starts from a finished picture, if this scene has nothing of its own. */
  steep(from: Buffer) {
    const gl = context()?.gl;
    if (!gl || !this.scene.steeps || this.width) return;
    programsOf(gl, this.scene);
    this.age = generation;
    this.size(gl);
    const { fbo, w, h } = this.front!;
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, from.fbo);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, fbo);
    gl.blitFramebuffer(
      ...([0, 0, from.w, from.h, 0, 0, w, h] as const),
      ...([gl.COLOR_BUFFER_BIT, gl.LINEAR] as const),
    );
  }

  resize(by: number) {
    this.scale = Math.max(0.35, Math.min(1, this.scale * by));
    this.meter.ms = NaN;
  }

  /** The finished picture, for the mixer. */
  get picture() {
    return this.age === generation ? this.out : undefined;
  }
  /** The finished picture on the shared canvas, for one drawImage. */
  present() {
    const c = context();
    return c && this.picture && present(c.gl, c.canvas, this.picture);
  }

  /**
   * Gives the memory back. The next picture starts from black, but the scene
   * remembers where it was, so it comes back with its next look.
   */
  rest() {
    const gl = context()?.gl;
    if (gl && this.age === generation) {
      drop(gl, this.front, this.back, this.out, ...this.bloom);
      drop(gl, ...(this.sims ?? []));
      this.meter.clear(gl);
    }
    this.forget();
  }
  private forget() {
    this.front = this.back = this.out = this.sims = undefined;
    this.bloom = [];
    this.meter.clear();
    this.leaving = false;
    this.last = NaN;
    this.owed = 0;
  }
}

export type Picture = { canvas: HTMLCanvasElement } & Size & { y: number };
export function present(gl: GL, canvas: HTMLCanvasElement, from: Buffer) {
  const { w, h } = from;
  if (canvas.width < w || canvas.height < h) {
    canvas.width = Math.max(canvas.width, w);
    canvas.height = Math.max(canvas.height, h);
  }
  gl.bindFramebuffer(gl.READ_FRAMEBUFFER, from.fbo);
  gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
  gl.blitFramebuffer(
    ...([0, 0, w, h, 0, 0, w, h] as const),
    ...([gl.COLOR_BUFFER_BIT, gl.NEAREST] as const),
  );
  // The GL origin is bottom left; drawImage counts from the top.
  return { canvas, w, h, y: canvas.height - h };
}
