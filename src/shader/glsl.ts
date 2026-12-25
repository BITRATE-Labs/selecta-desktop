// GLSL every scene starts with: what the music is doing, noise, colour,
// shapes and the Selecta logo as a solid object. docs/Shaders.md lists it.

/** Signal fields passed straight through as float uniforms of that name. */
export const passed = [
  ...["time", "beat", "phase", "bar", "phrase", "phraseIndex"],
  ...["bass", "mid", "high", "bassSlow", "midSlow", "highSlow"],
  ...["bassTime", "midTime", "highTime", "kick", "snare", "hat"],
  ...["kickAge", "snareAge", "kicks", "snares", "hats", "energy", "trend"],
  ...["calm", "build", "due", "drop", "dropAge", "drops", "deck", "on"],
] as const;

export const head = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
in vec2 vUv;
uniform vec2 res;
uniform float ${passed.join(", ")};
uniform vec4 uBars;
uniform float own[16];
uniform sampler2D uPrev, uSim, uBloom, uLevels, uWave, uPast;
uniform float uPastHead;
const float PI = 3.14159265359, TAU = 6.28318530718;

// --- What was drawn before. The picture lives in linear light, 1 is white.
vec3 prev(vec2 uv) { return texture(uPrev, uv).rgb; }
vec3 blur(vec2 uv) { return texture(uBloom, uv).rgb; }
vec4 simAt(vec2 uv) { return texture(uSim, uv); }
// p is centred, y up, 1 tall from the middle to the top edge.
vec2 toUv(vec2 p) { return p * vec2(res.y / res.x, 1.) * .5 + .5; }

// --- Sound. x runs 0 (30 Hz) to 1 (16 kHz), except wave: 21 ms left to right.
float spec(float x) { return texture(uLevels, vec2(x, .25)).r; }
float specSlow(float x) { return texture(uLevels, vec2(x, .75)).r; }
float wave(float x) { return texture(uWave, vec2(x, .5)).r; }
// The spectrum as it was: ago 0 is now, 1 is about four seconds back.
float past(float x, float ago) {
  return texture(uPast, vec2(x, fract(uPastHead - clamp(ago, 0., .985)))).r;
}
`;

// Simplex noise is adapted from webgl-noise, MIT licence:
const notice = `
// Array and textureless GLSL 2D/3D simplex noise functions.
// Author: Ian McEwan, Ashima Arts. Maintainer: stegu.
// Copyright (C) 2011 by Ashima Arts (Simplex noise)
// Copyright (C) 2011-2016 by Stefan Gustavson (Classic noise and others)
// Permission is hereby granted, free of charge, to any person obtaining a copy
// of this software and associated documentation files (the "Software"), to deal
// in the Software without restriction, including without limitation the rights
// to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
// copies of the Software, and to permit persons to whom the Software is
// furnished to do so, subject to the following conditions:
// The above copyright notice and this permission notice shall be included in
// all copies or substantial portions of the Software.
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
// IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
// FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
// AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
// LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
// OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
// THE SOFTWARE.
`;

export const library = `${notice}
vec3 mod289(vec3 x) { return x - floor(x * (1. / 289.)) * 289.; }
vec4 mod289(vec4 x) { return x - floor(x * (1. / 289.)) * 289.; }
vec2 mod289(vec2 x) { return x - floor(x * (1. / 289.)) * 289.; }
vec3 permute(vec3 x) { return mod289(((x * 34.) + 10.) * x); }
vec4 permute(vec4 x) { return mod289(((x * 34.) + 10.) * x); }
float snoise(vec2 v) {
  const vec4 C = vec4(.211324865405187, .366025403784439, -.577350269189626, .024390243902439);
  vec2 i = floor(v + dot(v, C.yy)), x0 = v - i + dot(i, C.xx);
  vec2 i1 = x0.x > x0.y ? vec2(1, 0) : vec2(0, 1);
  vec4 x12 = x0.xyxy + C.xxzz;
  x12.xy -= i1;
  i = mod289(i);
  vec3 p = permute(permute(i.y + vec3(0, i1.y, 1)) + i.x + vec3(0, i1.x, 1));
  vec3 m = max(.5 - vec3(dot(x0, x0), dot(x12.xy, x12.xy), dot(x12.zw, x12.zw)), 0.);
  m = m * m; m = m * m;
  vec3 x = 2. * fract(p * C.www) - 1., h = abs(x) - .5, a0 = x - floor(x + .5);
  m *= 1.79284291400159 - .85373472095314 * (a0 * a0 + h * h);
  return 130. * dot(m, vec3(a0.x * x0.x + h.x * x0.y, a0.yz * x12.xz + h.yz * x12.yw));
}
float snoise(vec3 v) {
  const vec2 C = vec2(1. / 6., 1. / 3.);
  const vec4 D = vec4(0, .5, 1, 2);
  vec3 i = floor(v + dot(v, C.yyy)), x0 = v - i + dot(i, C.xxx);
  vec3 g = step(x0.yzx, x0.xyz), l = 1. - g;
  vec3 i1 = min(g.xyz, l.zxy), i2 = max(g.xyz, l.zxy);
  vec3 x1 = x0 - i1 + C.xxx, x2 = x0 - i2 + C.yyy, x3 = x0 - D.yyy;
  i = mod289(i);
  vec4 p = permute(permute(permute(i.z + vec4(0, i1.z, i2.z, 1)) + i.y + vec4(0, i1.y, i2.y, 1)) + i.x + vec4(0, i1.x, i2.x, 1));
  vec3 ns = .142857142857 * D.wyz - D.xzx;
  vec4 j = p - 49. * floor(p * ns.z * ns.z), x_ = floor(j * ns.z), y_ = floor(j - 7. * x_);
  vec4 x = x_ * ns.x + ns.yyyy, y = y_ * ns.x + ns.yyyy, h = 1. - abs(x) - abs(y);
  vec4 b0 = vec4(x.xy, y.xy), b1 = vec4(x.zw, y.zw);
  vec4 s0 = floor(b0) * 2. + 1., s1 = floor(b1) * 2. + 1., sh = -step(h, vec4(0));
  vec4 a0 = b0.xzyw + s0.xzyw * sh.xxyy, a1 = b1.xzyw + s1.xzyw * sh.zzww;
  vec3 p0 = vec3(a0.xy, h.x), p1 = vec3(a0.zw, h.y), p2 = vec3(a1.xy, h.z), p3 = vec3(a1.zw, h.w);
  vec4 norm = 1.79284291400159 - .85373472095314 * vec4(dot(p0, p0), dot(p1, p1), dot(p2, p2), dot(p3, p3));
  p0 *= norm.x; p1 *= norm.y; p2 *= norm.z; p3 *= norm.w;
  vec4 m = max(.5 - vec4(dot(x0, x0), dot(x1, x1), dot(x2, x2), dot(x3, x3)), 0.);
  m = m * m;
  return 105. * dot(m * m, vec4(dot(p0, x0), dot(p1, x1), dot(p2, x2), dot(p3, x3)));
}

// --- Random numbers from integers, so every GPU agrees. All 0..1.
// mixBits is pcg3d from https://github.com/markjarzynski/PCG3D:
// Copyright 2020 Mark Jarzynski & Marc Olano. MIT licence, the same terms as
// the notice above, which apply to it as well.
uvec3 mixBits(uvec3 v) {
  v = v * 1664525u + 1013904223u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  v ^= v >> 16u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  return v;
}
vec3 rand3(vec3 p) {
  return vec3(mixBits(uvec3(ivec3(floor(p)) + 32768)) >> 8u) / 16777216.;
}
float rand(float x) { return rand3(vec3(x, 7, 13)).x; }
float rand(vec2 p) { return rand3(vec3(p, 3)).x; }
vec2 rand2(vec2 p) { return rand3(vec3(p, 5)).xy; }
// Cheap smooth noise, 0..1. Use snoise where direction artefacts would show.
float vnoise(vec2 p) {
  vec2 i = floor(p), f = p - i;
  f = f * f * (3. - 2. * f);
  return mix(mix(rand(i), rand(i + vec2(1, 0)), f.x),
             mix(rand(i + vec2(0, 1)), rand(i + 1.), f.x), f.y);
}
mat2 turn(float a) { float c = cos(a), s = sin(a); return mat2(c, s, -s, c); }
// Layered noise, about -1..1.
float fbm(vec2 p) {
  float sum = 0., a = .5;
  for (int i = 0; i < 4; i++) { sum += a * snoise(p); p = turn(.6) * p * 2.03 + 11.; a *= .5; }
  return sum;
}
float fbm(vec3 p) {
  float sum = 0., a = .5;
  for (int i = 0; i < 4; i++) { sum += a * snoise(p); p.xy = turn(.6) * p.xy; p = p * 2.03 + 11.; a *= .5; }
  return sum;
}
// A flow that swirls but never piles up. Good for warps.
vec2 curl(vec2 p, float t) {
  const float e = .02;
  float a = snoise(vec3(p, t));
  return vec2(snoise(vec3(p.x, p.y + e, t)) - a, a - snoise(vec3(p.x + e, p.y, t))) / e;
}

// --- Colour. All linear light.
vec3 hex(int c) {
  vec3 v = vec3((c >> 16) & 255, (c >> 8) & 255, c & 255) / 255.;
  return v * v * (v * .3 + .7);
}
float luma(vec3 c) { return dot(c, vec3(.2126, .7152, .0722)); }
vec3 hsv(float h, float s, float v) {
  return v * mix(vec3(1), clamp(abs(fract(h + vec3(0, 2. / 3., 1. / 3.)) * 6. - 3.) - 1., 0., 1.), s);
}
// Three phases of a cosine: base, swing, how often, where each starts.
vec3 waves(float t, vec3 base, vec3 swing, vec3 rate, vec3 at) {
  return base + swing * cos(TAU * (rate * t + at));
}
// The four logo colours in a loop.
vec3 brand(float t) {
  t = fract(t) * 4.;
  vec3 a = hex(0x2855cf), b = hex(0x995fff), c = hex(0xe28bff), d = hex(0x538bff);
  float f = smoothstep(0., 1., fract(t));
  return t < 1. ? mix(a, b, f) : t < 2. ? mix(b, c, f) : t < 3. ? mix(c, d, f) : mix(d, a, f);
}
vec3 fire(float t) { t = max(t, 0.); return vec3(t * 1.6, t * t * .8, t * t * t * .5); }
vec3 acid(float t) { return max(waves(t, vec3(.45, .5, .25), vec3(.45, .5, .3), vec3(1, 1, 2), vec3(.3, .02, .5)), 0.); }
vec3 ice(float t) { return max(waves(t, vec3(.25, .45, .7), vec3(.25, .4, .35), vec3(1), vec3(.55, .48, .4)), 0.); }
// The colour each deck has in the app: 1 cyan, 2 orange, 3 violet, 4 green.
vec3 deckColor() {
  int i = int(deck + .5) % 4;
  return hex(i == 0 ? 0x39dce2 : i == 1 ? 0xff9853 : i == 2 ? 0xbd9aff : 0x61e3a2);
}

// --- Shapes and folds.
float smin(float a, float b, float k) {
  float h = max(k - abs(a - b), 0.) / k;
  return min(a, b) - h * h * k * .25;
}
float box(vec3 p, vec3 b, float r) {
  vec3 q = abs(p) - b + r;
  return length(max(q, 0.)) + min(max(q.x, max(q.y, q.z)), 0.) - r;
}
float seg(vec2 p, vec2 a, vec2 b) {
  vec2 d = b - a;
  return length(p - a - d * clamp(dot(p - a, d) / dot(d, d), 0., 1.));
}
// Mirror into n wedges.
vec2 kaleido(vec2 p, float n) {
  float a = atan(p.y, p.x), w = PI / n;
  a = abs(mod(a + w, 2. * w) - w);
  return length(p) * vec2(cos(a), sin(a));
}
// A bright line at distance d, w wide, soft at the edge. 1 at its middle.
float glow(float d, float w) { d = w / (abs(d) + w); return d * d; }
mat3 turnY(float a) { float c = cos(a), s = sin(a); return mat3(c, 0, -s, 0, 1, 0, s, 0, c); }
mat3 turnX(float a) { float c = cos(a), s = sin(a); return mat3(1, 0, 0, 0, c, s, 0, -s, c); }
mat3 turnZ(float a) { float c = cos(a), s = sin(a); return mat3(c, s, 0, -s, c, 0, 0, 0, 1); }

// --- The Selecta logo, solid. Same four slanted bars as logo-bars.ts: 4 wide,
// 7 apart, leaning 16 degrees, here 5 deep. One unit is half its height (12).
const float LEAN = .286745;
float logoBar; // which bar the last logoSdf call was nearest, 0 to 3
float logoSdf(vec3 p) {
  vec3 q = p * 12.;
  q.x -= LEAN * q.y;
  float d = 1e3;
  for (int i = 0; i < 4; i++) {
    float b = box(vec3(q.x - (float(i) * 7. - 10.5), q.yz), vec3(2, uBars[i], 2.5), .85);
    if (b < d) { d = b; logoBar = float(i); }
  }
  return d * .87 / 12.;
}
vec3 logoColor(float bar) {
  return hex(bar < .5 ? 0x2855cf : bar < 1.5 ? 0x995fff : bar < 2.5 ? 0xe28bff : 0x538bff);
}
vec3 logoNormal(vec3 p) {
  vec2 e = vec2(1, -1) * .002;
  return normalize(e.xyy * logoSdf(p + e.xyy) + e.yyx * logoSdf(p + e.yyx) +
                   e.yxy * logoSdf(p + e.yxy) + e.xxx * logoSdf(p + e.xxx));
}
float logoNear; // closest the last logoTrace ray came, for edges and glow
// Distance along the ray to the logo, or -1. ro and rd in the logo's space.
float logoTrace(vec3 ro, vec3 rd) {
  logoNear = 1e3;
  // Skip empty space: a box around the bars at full height.
  vec3 k = 1. / rd, n = -ro * k, f = abs(k) * vec3(1.75, 1.8, .5);
  float a = max(max(-f.x + n.x, -f.y + n.y), -f.z + n.z), b = min(min(f.x + n.x, f.y + n.y), f.z + n.z);
  if (a > b || b < 0.) return -1.;
  float t = max(a, 0.);
  for (int i = 0; i < 56 && t < b; i++) {
    float d = logoSdf(ro + rd * t);
    logoNear = min(logoNear, d);
    if (d < .0012) return t;
    t += d;
  }
  return -1.;
}
// Studio lights plus the scene itself wrapped around the object.
vec3 logoEnv(vec3 d) {
  vec2 uv = vec2(atan(d.x, d.z) / TAU + .5, asin(clamp(d.y, -1., 1.)) / PI + .5);
  vec3 c = blur(uv) * 1.6 + vec3(.01, .012, .02);
  c += vec3(.9, .95, 1) * 5. * smoothstep(.86, .95, dot(d, normalize(vec3(-.45, .5, .8))));
  c += brand(.55) * 5. * smoothstep(.8, .97, dot(d, normalize(vec3(.95, .1, .35))));
  c += vec3(1, .97, .93) * 1.5 * exp(-pow(abs(d.y + .25) * 14., 2.));
  return c;
}
const int CHROME = 0, GLASS = 1, NEON = 2, LACQUER = 3;
// Light leaving point p of the logo towards the eye, in the logo's space.
// view turns directions from there back to the world the lights are in.
vec3 logoShade(vec3 p, vec3 rd, mat3 view, int material) {
  vec3 n = logoNormal(p), own = logoColor(logoBar);
  float facing = max(dot(n, -rd), 0.), rim = pow(1. - facing, 5.);
  vec3 mirror = logoEnv(view * reflect(rd, n));
  if (material == CHROME) return mirror * mix(vec3(.82, .85, .92), vec3(1), rim) + own * kick * .35;
  if (material == LACQUER) {
    float light = max(dot(view * n, normalize(vec3(-.4, .6, .8))), 0.);
    return own * (.12 + .9 * light + kick) + mirror * (.06 + .94 * rim);
  }
  if (material == NEON) return own * (.5 + 5. * facing * facing * (.35 + kick)) + mirror * rim * .5;
  // Glass: what is behind, bent and split by colour, under a clear coat.
  vec3 behind;
  for (int c = 0; c < 3; c++)
    behind[c] = logoEnv(view * refract(rd, n, 1. / (1.38 + .06 * float(c))))[c];
  return behind * mix(vec3(1), own * 2.2, .55) + mirror * (.05 + .95 * rim) + own * (.04 + kick * .4);
}
// The whole logo in one call: size 1 fills the height, spin turns it. Returns
// colour with coverage in a, ready for draw(). logoNear is left for glows.
vec4 logo(vec2 p, mat3 spin, float size, int material) {
  mat3 back = transpose(spin);
  vec3 eye = vec3(0, 0, 5), dir = normalize(vec3(p / size, 0) - eye);
  float t = logoTrace(back * eye, back * dir);
  if (t < 0.) return vec4(0);
  return vec4(logoShade(back * eye + back * dir * t, back * dir, spin, material), 1);
}
`;

export const vertex = `#version 300 es
out vec2 vUv;
void main() {
  vUv = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.;
  gl_Position = vec4(vUv * 2. - 1., 0, 1);
}`;
