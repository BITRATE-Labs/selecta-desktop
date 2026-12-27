// The logo as a solid piece of metal over the finished picture. Its sides are
// the outline drawn out, its face is the distance field, so an edge is as sharp
// as the picture it came from. The finished picture, which has no logo in it
// yet, is wrapped round it and is what the metal shows. Nothing here feeds
// back.
import {
  buffer,
  compile,
  context,
  contextAge,
  drop,
  Meter,
  pass,
  sample,
  settle,
  shrink,
  triangle,
  type Buffer,
  type Program,
} from "./engine";
import type { Pose } from "./logo";
import type { Mark } from "./mark";

type GL = WebGL2RenderingContext;
/** Room round it for its shadow, in logo units. */
const PAD = 0.16;

const solidVertex = `#version 300 es
layout(location = 0) in vec4 aEnds;
layout(location = 1) in vec4 aOut;
uniform vec2 uFit, uBox, uTurn; // units to the drawn part; half the textures; cos, sin
uniform float uDeep;
uniform int uPart; // 0 the sides, 1 the face or the back, 2 the shadow
out vec3 vAt, vOut;
void main() {
  bool far = (gl_VertexID & 1) == 1, up = gl_VertexID > 1;
  if (uPart == 0) {
    vAt = vec3(far ? aEnds.zw : aEnds.xy, up ? uDeep : -uDeep);
    vOut = vec3(far ? aOut.zw : aOut.xy, 0);
  } else {
    vec2 box = uBox + (uPart == 2 ? ${PAD} : 0.);
    float front = uTurn.x < 0. ? -1. : 1.;
    vAt = vec3((far ? 1. : -1.) * box.x, (up ? 1. : -1.) * box.y, uPart == 2 ? 0. : front * uDeep);
    vOut = vec3(0, 0, front);
  }
  vec3 at = vec3(uTurn.x * vAt.x + uTurn.y * vAt.z, vAt.y, uTurn.x * vAt.z - uTurn.y * vAt.x);
  gl_Position = vec4(at.xy * uFit, -at.z / (length(uBox) + uDeep) * .9, 1);
}`;
const solid = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
in vec3 vAt, vOut;
uniform sampler2D uFar, uPaint, uAround;
uniform vec2 uBox, uTurn;
uniform float uDeep, uBevel, uEye, uCard;
uniform int uPart;
out vec4 outColor;
const float PI = 3.14159265359;
const vec3 KEY = vec3(-.3528, .3087, .8820);
vec2 uvAt(vec2 p) { return p / uBox * .5 + .5; }
float far(vec2 p) {
  vec2 q = clamp(p, -uBox, uBox), o = p - q;
  return textureLod(uFar, uvAt(q), 0.).r + length(o);
}
vec3 turned(vec3 v) { return vec3(uTurn.x * v.x + uTurn.y * v.z, v.y, uTurn.x * v.z - uTurn.y * v.x); }
// "fine": how much the surface bends within a pixel. There the reflection and the
// lights get softer, or a thin bevel would glitter. "front": it is a face.
vec3 lit(vec3 d, float fine, float front) {
  // The whole picture is in front, and mirrored once more behind: no seam. Left
  // is right, as in a mirror, or the front would look like a window.
  vec2 uv = vec2(.5 - atan(d.x, d.z) / PI, asin(clamp(d.y, -1., 1.)) / PI + .5), e = vec2(.0072, 0);
  float lod = max(log2(fine * 300.), 0.), rough = clamp(.18 + 2. * fine, 0., 1.);
  vec3 c = textureLod(uAround, uv, lod).rgb * .4 + .15 * (
    textureLod(uAround, uv + e.xy, lod).rgb + textureLod(uAround, uv - e.xy, lod).rgb +
    textureLod(uAround, uv + e.yx, lod).rgb + textureLod(uAround, uv - e.yx, lod).rgb);
  // What is dark in the picture is dark in the metal.
  c = pow(c, vec3(1.5)) * 7.5;
  // Broad studio lights show its edges in a dark scene too.
  float key = pow(max(dot(d, KEY), 0.), mix(55., 9., rough));
  float strip = pow(max(dot(d, normalize(vec3(.85, -.15, .6))), 0.), mix(90., 14., rough));
  float low = exp(-pow((d.y + .27) * mix(24., 8., rough), 2.));
  c += .48 * (vec3(.012, .018, .03) + vec3(.9, .96, 1) * key * 2.8 + vec3(.65, .8, 1) * strip * 1.8 + vec3(1, .98, .95) * low * 1.3);
  // A face is never so dark that the name is lost. That light comes from above,
  // has the colour of the picture, and only shows where the metal shows nothing.
  vec3 air = textureLod(uAround, vec2(.5), 9.).rgb;
  air = mix(vec3(.82, .92, 1), air / max(max(air.r, max(air.g, air.b)), .02), .7);
  return c + air * front * max(0., mix(.16, .8, smoothstep(-.2, .7, d.y)) - dot(c, vec3(.2126, .7152, .0722)));
}
void main() {
  float d = 0., a = 1., print = 0., edge;
  if (uPart == 2) {
    // Dark air close to it, only just.
    outColor = vec4(0, 0, 0, .2 * exp(-max(far(vAt.xy), 0.) * 26.) * smoothstep(${PAD}, .06, far(vAt.xy)));
    return;
  }
  vec3 n = normalize(vOut);
  // Nothing real is quite flat: a little round, it shows more of the picture
  // than one spot. Only the light knows, the shape does not.
  if (uPart == 1) {
    d = far(vAt.xy);
    a = clamp(.5 - d / max(fwidth(d), 1e-5), 0., 1.);
    float e = max(uBevel * .3, 2. * uBox.x / float(textureSize(uFar, 0).x));
    vec2 slope = vec2(far(vAt.xy + vec2(e, 0)) - far(vAt.xy - vec2(e, 0)), far(vAt.xy + vec2(0, e)) - far(vAt.xy - vec2(0, e)));
    edge = smoothstep(-uBevel, 0., d);
    n = normalize(mix(vec3(vAt.xy / uBox * vec2(.1, .22), n.z), vec3(slope / max(length(slope), 1e-5), 0), .5 * edge));
    print = n.z > 0. ? 1. - smoothstep(.2, .8, edge) : 0.;
  } else {
    edge = smoothstep(uDeep - uBevel, uDeep, abs(vAt.z));
    n = normalize(n + vec3(0, .3 * vAt.y / uBox.y, .4 * vAt.z / uDeep));
    n = normalize(mix(n, vec3(0, 0, sign(vAt.z)), .5 * edge));
  }
  n = turned(n);
  vec3 eye = normalize(vec3(0, 0, uEye) - turned(vAt));
  float facing = max(dot(n, eye), 0.);
  vec3 c = lit(reflect(-eye, n), length(fwidth(n)), uPart == 1 ? 1. - edge : 0.);
  // The bevel glints where it is turned to the key light and is dark opposite.
  float to = dot(normalize(n.xy + 1e-4), normalize(KEY.xy));
  c = mix(c, c * (.35 + .35 * to) + vec3(.9, .96, 1) * 2.6 * pow(max(to, 0.), 3.), edge);
  c *= (.72 + .28 * pow(1. - facing, 5.)) * 1.3;
  vec4 art = textureLod(uPaint, uvAt(vAt.xy), 0.);
  c *= mix(vec3(1), vec3(.09, .035, .16), art.a * print * (1. - uCard));
  // Bright light rolls off without going white at once.
  c = pow(mix(c / (1. + c), c / (1. + max(c.r, max(c.g, c.b))), .6), vec3(1. / 2.2));
  // A picture that is no logo keeps its own face, under a thin gloss.
  c = mix(c, pow(art.rgb, vec3(1. / 2.2)) * mix(.4, 1., facing) + c * .08, print * uCard);
  outColor = vec4(c * a, a);
}`;
const lay = `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uFrom;
out vec4 outColor;
void main() { outColor = textureLod(uFrom, vUv, 0.); }`;

type Programs = { age: number; solid: Program; lay: Program; shrink: Program };
let made: Programs | undefined;
function programs(gl: GL) {
  if (made?.age !== contextAge())
    made = {
      age: contextAge(),
      solid: compile(gl, "logo", solid, solidVertex),
      lay: compile(gl, "logo over", lay),
      shrink: compile(gl, "logo round", shrink),
    };
  return made;
}
export async function prepareChrome() {
  const gl = context()?.gl;
  if (!gl) return;
  const p = programs(gl);
  await settle(gl, [p.solid, p.lay, p.shrink]);
}

/** What the graphics card holds of a logo. One for the page. */
type Held = {
  age: number;
  mark: Mark;
  far: WebGLTexture;
  paint: WebGLTexture;
  lines: WebGLBuffer;
  shape: WebGLVertexArrayObject;
};
let held: Held | undefined;
function hold(gl: GL, mark: Mark): Held {
  if (held?.age === contextAge()) {
    if (held.mark === mark) return held;
    gl.deleteTexture(held.far);
    gl.deleteTexture(held.paint);
    gl.deleteBuffer(held.lines);
    gl.deleteVertexArray(held.shape);
  }
  const { w, h } = mark;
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
  const shape = gl.createVertexArray()!,
    lines = gl.createBuffer()!;
  gl.bindVertexArray(shape);
  gl.bindBuffer(gl.ARRAY_BUFFER, lines);
  gl.bufferData(gl.ARRAY_BUFFER, mark.lines, gl.STATIC_DRAW);
  for (const at of [0, 1]) {
    gl.enableVertexAttribArray(at);
    gl.vertexAttribPointer(at, 4, gl.FLOAT, false, 32, at * 16);
    gl.vertexAttribDivisor(at, 1);
  }
  gl.bindVertexArray(null);
  return (held = {
    ...{ mark, age: contextAge(), shape, lines },
    far: texture(gl.R16F, gl.RED, gl.FLOAT, mark.far),
    paint: texture(gl.SRGB8_ALPHA8, gl.RGBA, gl.UNSIGNED_BYTE, mark.paint),
  });
}

/** Picture heights a unit is. At size 1 the logo is up to 28% of the picture
 * wide or high: it reads in every scene and leaves the scene alone. */
const fitOf = ({ half: [w, h] }: Mark, aspect: number, size: number) =>
  Math.min((aspect * 0.28 * size) / w, (0.28 * size) / h);

/** The logo over one show's picture. */
export class Chrome {
  private age = -1;
  private out?: Buffer;
  private around?: Buffer;
  private flat?: Buffer;
  /** Four samples a pixel, and depth, for the sides. */
  private fine?: {
    fbo: WebGLFramebuffer;
    colour: WebGLRenderbuffer;
    depth: WebGLRenderbuffer;
  };
  private meter = new Meter();
  /** GPU time, smoothed, or 0 while it is away. */
  get gpuMs() {
    return this.out ? this.meter.ms || 0 : 0;
  }

  private size(gl: GL, from: Buffer, w: number, h: number) {
    const out = (this.out ??= buffer(gl, from.w, from.h, {
      ...{ half: false, wrap: true },
    }));
    const around = (this.around ??= buffer(gl, 512, 256, {
      ...{ half: false, wrap: true, levels: 10 },
    }));
    if (this.fine && this.flat?.w === w && this.flat.h === h)
      return { out, around, flat: this.flat, fine: this.fine };
    this.unfine(gl);
    const flat = (this.flat = buffer(gl, w, h, { half: false, near: true }));
    const fbo = gl.createFramebuffer()!,
      colour = gl.createRenderbuffer()!,
      depth = gl.createRenderbuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    for (const [store, format, place] of [
      [colour, gl.RGBA8, gl.COLOR_ATTACHMENT0],
      [depth, gl.DEPTH_COMPONENT16, gl.DEPTH_ATTACHMENT],
    ] as const) {
      gl.bindRenderbuffer(gl.RENDERBUFFER, store);
      gl.renderbufferStorageMultisample(
        ...([gl.RENDERBUFFER, 4, format, w, h] as const),
      );
      gl.framebufferRenderbuffer(
        ...([gl.FRAMEBUFFER, place, gl.RENDERBUFFER, store] as const),
      );
    }
    this.fine = { fbo, colour, depth };
    return { out, around, flat, fine: this.fine };
  }

  /** `from` with the logo over it. `from` itself is left alone. */
  draw(gl: GL, mark: Mark, from: Buffer, t: number, { yaw, size }: Pose) {
    if (this.age !== contextAge()) this.forget();
    this.age = contextAge();
    const p = programs(gl),
      one = hold(gl, mark),
      scale = fitOf(mark, from.w / from.h, size),
      // Half the part of the picture it can ever be in, in units.
      wide = Math.hypot(mark.half[0], mark.deep) + PAD,
      tall = mark.half[1] + PAD,
      // Even with the picture, so that its middle is a corner of four pixels.
      even = (units: number, most: number) =>
        Math.min(most, 2 * Math.ceil((units * scale * from.h) / 2)) & ~1,
      w = even(wide, from.w),
      h = even(tall, from.h);
    const { out, around, flat, fine } = this.size(gl, from, w, h);
    [p.solid, p.lay, p.shrink].forEach((one) => one.check());
    const timed = this.meter.begin(gl, t);
    gl.disable(gl.BLEND);

    // The picture as surroundings: sixteen texels to one, so nothing sparkles.
    pass(gl, p.shrink, around);
    sample(gl, p.shrink, "uFrom", 0, from.tex);
    gl.uniform2f(p.shrink.at("px"), 1 / from.w, 1 / from.h);
    gl.uniform1f(p.shrink.at("cut"), 0);
    triangle(gl);
    gl.bindTexture(gl.TEXTURE_2D, around.tex);
    gl.generateMipmap(gl.TEXTURE_2D);

    const s = p.solid;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fine.fbo);
    gl.viewport(0, 0, w, h);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.useProgram(s.program);
    const unit = scale * from.h;
    gl.uniform2f(s.at("uFit"), unit / w, unit / h);
    gl.uniform2f(s.at("uBox"), ...mark.box);
    gl.uniform2f(s.at("uTurn"), Math.cos(yaw), Math.sin(yaw));
    gl.uniform1f(s.at("uDeep"), mark.deep);
    gl.uniform1f(s.at("uBevel"), mark.bevel);
    gl.uniform1f(s.at("uEye"), 1.5 * Math.max(...mark.half));
    gl.uniform1f(s.at("uCard"), +mark.card);
    sample(gl, s, "uFar", 0, one.far);
    sample(gl, s, "uPaint", 1, one.paint);
    sample(gl, s, "uAround", 2, around.tex);
    const part = (n: number) => gl.uniform1i(s.at("uPart"), n);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    part(2);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    // The sides hide each other. From straight ahead none of them shows.
    gl.enable(gl.DEPTH_TEST);
    gl.bindVertexArray(one.shape);
    part(0);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, mark.lines.length / 8);
    gl.bindVertexArray(null);
    gl.disable(gl.DEPTH_TEST);
    // All of it is behind the plane of the face that is turned to us.
    part(1);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.disable(gl.BLEND);

    const copy = (
      a: WebGLFramebuffer,
      b: WebGLFramebuffer,
      w: number,
      h: number,
    ) => {
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, a);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, b);
      gl.blitFramebuffer(
        ...([0, 0, w, h, 0, 0, w, h] as const),
        ...([gl.COLOR_BUFFER_BIT, gl.NEAREST] as const),
      );
    };
    copy(fine.fbo, flat.fbo, w, h);
    copy(from.fbo, out.fbo, from.w, from.h);
    pass(gl, p.lay, out);
    gl.viewport((from.w - w) >> 1, (from.h - h) >> 1, w, h);
    sample(gl, p.lay, "uFrom", 0, flat.tex);
    gl.enable(gl.BLEND);
    triangle(gl);
    gl.disable(gl.BLEND);
    if (timed) this.meter.end(gl);
    return out;
  }

  private unfine(gl: GL) {
    drop(gl, this.flat);
    if (this.fine) {
      gl.deleteFramebuffer(this.fine.fbo);
      gl.deleteRenderbuffer(this.fine.colour);
      gl.deleteRenderbuffer(this.fine.depth);
    }
  }
  private forget() {
    this.out = this.around = this.flat = this.fine = undefined;
    this.meter.clear();
  }
  /** Gives the memory back. */
  rest() {
    const gl = context()?.gl;
    if (gl && this.out && this.age === contextAge()) {
      drop(gl, this.out, this.around);
      this.unfine(gl);
      this.meter.clear(gl);
    }
    this.forget();
  }
}
