// GLSL every scene starts with: what the music is doing, noise, colour,
// shapes and a wheel of bars as a solid object. docs/Shaders.md lists it.

/** Signal fields passed straight through as float uniforms of that name. */
export const passed = [
  ...["time", "beat", "phase", "bar", "phrase", "phraseIndex"],
  ...["bass", "mid", "high", "bassSlow", "midSlow", "highSlow"],
  ...["bassTime", "midTime", "highTime", "kick", "snare", "hat"],
  ...["kickAge", "snareAge", "kicks", "snares", "hats", "energy", "trend"],
  ...["calm", "build", "due", "drop", "dropAge", "drops", "deck", "on"],
  "dueSec",
] as const;

export const head = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
in vec2 vUv;
uniform vec2 res;
uniform float ${passed.join(", ")};
uniform vec4 uBars;
uniform vec3 uTint[4];
// The tracks that are heard together. Of each cell: where it begins in turns,
// how lit it is, its size. Then the point they meet at, the first border, and
// how much more than two meet. A double closes in before it hits. From the fifth
// cell on, and in the second point, it is how it was at the last drop.
uniform vec3 uCell[8], uCellInk[16];
uniform vec2 uDivision; // strength of the cell colours and of the edges
uniform vec2 uCellRay[8]; // which way each border runs
uniform vec4 uMeets[2];
#define uMeet uMeets[0]
uniform float uClose;
uniform float own[16];
uniform sampler2D uPrev, uSim, uBloom, uLevels, uWave, uPast;
uniform float uPastHead;
uniform vec3 uInk[4];  // four colours of light, from the logo that is worn
const float PI = 3.14159265359, TAU = 6.28318530718;

// --- What was drawn before. The picture lives in linear light, 1 is white.
vec3 prev(vec2 uv) { return textureLod(uPrev, uv, 0.).rgb; }
vec3 blur(vec2 uv) { return textureLod(uBloom, uv, 0.).rgb; }
vec4 simAt(vec2 uv) { return textureLod(uSim, uv, 0.); }
// p is centred, y up, 1 tall from the middle to the top edge.
vec2 toUv(vec2 p) { return p * vec2(res.y / res.x, 1.) * .5 + .5; }

// --- Sound. x runs 0 (30 Hz) to 1 (16 kHz), except wave: 21 ms left to right.
float spec(float x) { return textureLod(uLevels, vec2(x, .25), 0.).r; }
float specSlow(float x) { return textureLod(uLevels, vec2(x, .75), 0.).r; }
float wave(float x) { return textureLod(uWave, vec2(x, .5), 0.).r; }
// The spectrum as it was: ago 0 is now, 1 is about four seconds back.
float past(float x, float ago) {
  return textureLod(uPast, vec2(x, fract(uPastHead - clamp(ago, 0., .985))), 0.).r;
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
// The four colours of the logo that is worn, in a loop.
vec3 brand(float t) {
  t = fract(t) * 4.;
  vec3 a = uInk[0], b = uInk[1], c = uInk[2], d = uInk[3];
  float f = smoothstep(0., 1., fract(t));
  return t < 1. ? mix(a, b, f) : t < 2. ? mix(b, c, f) : t < 3. ? mix(c, d, f) : mix(d, a, f);
}
// The set's own three: bone for light, alarm for damage, acid for a rare seam.
const vec3 BONE = vec3(.93, .87, .76), ALARM = vec3(1., .035, .03), ACID = vec3(.5, 1., .02);
vec3 fire(float t) { t = max(t, 0.); return vec3(t * 1.6, t * t * .8, t * t * t * .5); }
vec3 acid(float t) { return max(waves(t, vec3(.45, .5, .25), vec3(.45, .5, .3), vec3(1, 1, 2), vec3(.3, .02, .5)), 0.); }
vec3 ice(float t) { return max(waves(t, vec3(.25, .45, .7), vec3(.25, .4, .35), vec3(1), vec3(.55, .48, .4)), 0.); }
// The colour each deck has in the app: 1 cyan, 2 orange, 3 violet, 4 green.
vec3 deckColor() {
  int i = int(deck + .5) % 4;
  return hex(i == 0 ? 0x39dce2 : i == 1 ? 0xff9853 : i == 2 ? 0xbd9aff : 0x61e3a2);
}

// The track that has the room, and the one coming in. From their covers, or
// their keys, or the logo. t loops through a track's two colours.
vec3 tintNow(float t) { return mix(uTint[0], uTint[1], .5 - .5 * cos(TAU * t)); }
vec3 tintNext(float t) { return mix(uTint[2], uTint[3], .5 - .5 * cos(TAU * t)); }
const float LEAN = .286745;

// --- Cells: two to four tracks, each with a part of the picture round one
// point, as src/shader/cells.ts lays them out.
bool split() { return uDivision.x > 0. && uCell[1].z > 0.; }
vec3 cellTint(int i, float t) { return mix(uCellInk[i * 2], uCellInk[i * 2 + 1], .5 - .5 * cos(TAU * t)); }
vec2 cellMeet() { return uMeet.xy * vec2(res.x / res.y, 1); }
vec2 cellRay(float at) {
  at = (at + uMeet.z) * TAU;
  return normalize(vec2(sin(at) * res.x / res.y, cos(at)));
}
// The cell a point is in, the one across the nearest border, how far that is
// and the way from it. With live at 1 the borders are the sound itself. cellFlat
// is the distance without it. With then at 1 it is how they were at the drop.
int cellIn, cellBy;
float cellEdge, cellFlat;
vec2 cellOff;
void cellsAt(vec2 p, float live, int then) {
  vec4 meet = uMeets[then];
  vec2 o = p - meet.xy * vec2(res.x / res.y, 1), dir = vec2(0, 1);
  float at = fract(atan(o.x * res.y / res.x, o.y) / TAU - meet.z), along = 0., across = 0.;
  int first = then * 4, near = first, last = first;
  cellEdge = 1e3;
  cellIn = first;
  for (int i = first; i < first + 4 && uCell[i].z > 0.; i++) {
    last = i;
    if (at >= uCell[i].x) cellIn = i;
    vec2 r = uCellRay[i];
    float t = dot(o, r), x = dot(o, vec2(r.y, -r.x)), d = t > 0. ? abs(x) : length(o);
    if (d < cellEdge) { cellEdge = d; near = i; along = t; across = x; dir = r; }
  }
  int prior = near > first ? near - 1 : last;
  cellBy = cellIn == near ? prior : near;
  cellOff = normalize(o + 1e-5);
  cellFlat = cellEdge;
  if (along <= 0.) return;
  // Up and down are one line while only two meet, so both sway the same way.
  float way = near == first ? -1. : 1., x = .5 + .5 * (meet.y + way * along) + .17 * float(near) * meet.w;
  float sway = .16 * wave(1. - abs(1. - x)) * (.4 + bass) * live * mix(1., smoothstep(0., .3, along), meet.w);
  // A narrow one is still a crack.
  float k = along * way * 5., i = floor(k), thin = min(uCell[near].z, uCell[prior].z);
  sway += (mix(rand(i), rand(i + 1.), k - i) - .5) * .2 * (1. - smoothstep(.04, .22, thin)) * mix(1., smoothstep(0., .2, along), meet.w);
  across -= way * sway;
  cellIn = across > 0. ? near : prior;
  cellBy = across > 0. ? prior : near;
  cellEdge = abs(across);
  cellOff = vec2(dir.y, -dir.x) * (across > 0. ? 1. : -1.);
}
// What the room hears at this spot: every track colours its own cell.
bool cellKnown = false;
vec3 tint(float t) {
  vec3 c = tintNow(t);
  if (!split()) return c;
  if (!cellKnown) cellsAt((vUv * 2. - 1.) * vec2(res.x / res.y, 1), 0., 0);
  cellKnown = true;
  float k = .5 + .5 * smoothstep(0., mix(.25, .06, uDivision.y), cellEdge);
  return mix(c, mix(cellTint(cellBy, t), cellTint(cellIn, t), k), uDivision.x * mix(uCell[cellBy].y, uCell[cellIn].y, k));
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

// --- The wheel: twenty of the leaning bars set round a ring, 1 from its middle
// to its longest tip, as long as their bands are loud. Scenes may break it, bend
// it and melt it. They never draw a logo: src/shader/logo.ts does that.
float wheelBar; // which band and colour the last call was nearest, 0 to 3
float wheelSdf(vec3 p) {
  float at = atan(p.y, p.x) / TAU * 20., near = floor(at + .5), way = at > near ? 1. : -1., d = 1e3;
  for (int i = 0; i < 2; i++) {
    float n = near + float(i) * way, no = mod(n, 4.);
    vec2 q = p.xy * turn(n / 20. * TAU) - vec2(.66, 0);
    q.y -= LEAN * q.x;
    float b = box(vec3(q, p.z), vec3(min(.05 + .25 * uBars[int(no)] / 12., .34), .055, .13), .025);
    if (b < d) { d = b; wheelBar = no; }
  }
  return d * .87;
}
// The outline alone, for flat pictures and for ink.
float wheelFlat(vec2 p) { return wheelSdf(vec3(p, 0)); }
vec3 barColor(float bar) { return uInk[int(bar)]; }
vec3 wheelNormal(vec3 p) {
  vec2 e = vec2(1, -1) * .002;
  return normalize(e.xyy * wheelSdf(p + e.xyy) + e.yyx * wheelSdf(p + e.yyx) +
                   e.yxy * wheelSdf(p + e.yxy) + e.xxx * wheelSdf(p + e.xxx));
}
float wheelNear; // closest the last wheelTrace ray came, for edges and glow
// Distance along the ray to the wheel, or -1. ro and rd in the wheel's space.
float wheelTrace(vec3 ro, vec3 rd) {
  // Seen flat first, so a glow does not stop at the box below.
  wheelNear = abs(rd.z) > .05 ? wheelFlat((ro - rd * ro.z / rd.z).xy) * abs(rd.z) : 1e3;
  // Skip empty space.
  vec3 k = 1. / rd, n = -ro * k, f = abs(k) * vec3(1.1, 1.1, .2);
  float a = max(max(-f.x + n.x, -f.y + n.y), -f.z + n.z), b = min(min(f.x + n.x, f.y + n.y), f.z + n.z);
  if (a > b || b < 0.) return -1.;
  float t = max(a, 0.);
  for (int i = 0; i < 64 && t < b; i++) {
    float d = wheelSdf(ro + rd * t);
    wheelNear = min(wheelNear, d);
    if (d < .0012) return t;
    t += d;
  }
  return -1.;
}
// Studio lights plus the scene itself wrapped around the object.
vec3 studioEnv(vec3 d) {
  vec2 uv = vec2(atan(d.x, d.z) / TAU + .5, asin(clamp(d.y, -1., 1.)) / PI + .5);
  vec3 c = blur(uv) * 1.6 + vec3(.01, .012, .02);
  c += vec3(.9, .95, 1) * 5. * smoothstep(.86, .95, dot(d, normalize(vec3(-.45, .5, .8))));
  c += brand(.55) * 5. * smoothstep(.8, .97, dot(d, normalize(vec3(.95, .1, .35))));
  c += vec3(1, .97, .93) * 1.5 * exp(-pow(abs(d.y + .25) * 14., 2.));
  return c;
}
const int CHROME = 0, NEON = 1;
// The wheel in one call: size 1 fills the height, spin turns it. Returns colour
// with coverage in a, ready for draw(). wheelNear is left for glows.
vec4 wheel(vec2 p, mat3 spin, float size, int material) {
  mat3 back = transpose(spin);
  vec3 eye = back * vec3(0, 0, 5), dir = back * normalize(vec3(p / size, -5));
  float t = wheelTrace(eye, dir);
  if (t < 0.) return vec4(0);
  vec3 n = wheelNormal(eye + dir * t), mine = barColor(wheelBar), mirror = studioEnv(spin * reflect(dir, n));
  float facing = max(dot(n, -dir), 0.), rim = pow(1. - facing, 5.);
  if (material == NEON) return vec4(mine * (.5 + 5. * facing * facing * (.35 + kick)) + mirror * rim * .5, 1);
  return vec4(mirror * mix(vec3(.82, .85, .92), vec3(1), rim) + mine * kick * .35, 1);
}
`;

export const vertex = `#version 300 es
out vec2 vUv;
void main() {
  vUv = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.;
  gl_Position = vec4(vUv * 2. - 1., 0, 1);
}`;
