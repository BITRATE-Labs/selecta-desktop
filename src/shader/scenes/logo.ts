// Broken Mirror: the Selecta logo as one solid that music breaks. It stands
// whole on the beat, every snare blows shards off it, and it is whole again
// before the next one. Phrases move between three acts: clear glass in a red
// room, liquid chrome in a black one, and black stone with fire inside in a
// blue one. In a breakdown the shards hang at many depths and only line up as
// the logo from one spot, which the camera reaches as the build ends.
import type { Scene } from "../scene";

const common = `
const int SEGS = 6, SHARDS = 48;
const float FLOOR = -1.45;
// Slow facts from each(): the camera, then what this moment is.
#define EYE vec3(own[0], own[1], own[2])
#define AIM vec3(own[3], own[4], own[5])
#define LENS own[6]
#define ROLL own[7]
#define SPIN own[8]
#define ACT floor(own[9])
#define FLIP step(.25, fract(own[9]))
#define SHEAR own[10]
#define GLASSY own[11]
#define ARMY own[12]
#define FLING own[13]
#define MELT own[14]
#define BLACK own[15]
// Where the scattered shards of a breakdown line up as the logo.
const vec3 SPOT = vec3(0, -.3, 3.7);
const vec2 APART = vec2(4.4, 4.6); // between the logos of the army

// The room's colour, the logo's own light, and the snare's flash. A room and
// its logo never share a hue.
vec3 ink(float t) {
  float w = .5 + .5 * sin(t * TAU);
  vec3 loud = ACT < 1. ? mix(hex(0xff0a14), hex(0xff3c08), w * .7)
            : ACT < 2. ? mix(vec3(.42, .5, .62), vec3(.6), w)
            : mix(hex(0x0a28ff), hex(0x5a18ff), w * (.3 + .7 * FLIP));
  if (ACT < 1. && FLIP > 0.) loud = mix(hex(0xff0850), hex(0xc010ff), w * .6);
  return mix(loud * 1.4, mix(hex(0x4030ff), hex(0x9040ff), w), calm);
}
vec3 hot(float t) {
  float w = .5 + .5 * sin(t * TAU);
  vec3 loud = ACT < 1. ? mix(hex(0x30d8ff), hex(0xf0fbff), w)
            : ACT < 2. ? mix(hex(0xff20c8), hex(0x7a38ff), w)
            : mix(hex(0xff5a08), hex(0xffc860), w);
  return mix(loud * 1.4, mix(hex(0xd890ff), hex(0x90d0ff), w), calm);
}
// The colour the snare throws on the back wall.
vec3 blaze() {
  float w = mod(snares, 2.);
  return mix(ACT < 1. ? mix(hex(0x0040ff), hex(0x0098ff), w) * 1.3 : ACT < 2. ? mix(hex(0xa010ff), hex(0xff1090), w)
    : mix(hex(0xff4a00), hex(0xff1840), w), hex(0x8060ff), calm);
}
vec4 cell(int id, int row) { return texelFetch(uSim, ivec2(id, row), 0); }
float band(int b) { return b == 0 ? bass : b == 1 ? spec(.35) : b == 2 ? mid : high; }
float barHalf(int b) { return uBars[b] / 12. * (.9 + .25 * band(b)); }
float barX(int b) { return float(b) * .5833 - .875; }
// Out in two frames, hangs almost still, then slams shut. 1 is fully out.
float burst(float age) {
  float g = clamp((age - .2) / .15, 0., 1.);
  return (1. - exp(-(age + .012) * 55.)) * (.88 + .6 * min(age, .2)) * (1. - g * g * g);
}
// The same in slow motion for the four beats after a drop.
float dropBurst(float b) {
  float g = clamp((b - 3.45) / .55, 0., 1.);
  return (.55 * (1. - exp(-b * 9.)) + .17 * b) * (1. - g * g * g);
}
// Middle of a shard in the whole logo.
vec3 home(int id) {
  int b = id / 12, j = (id % 12) / 2;
  float y = ((float(j) + .5) / float(SEGS) * 2. - 1.) * barHalf(b);
  return vec3(barX(b) + LEAN * y, y, 0);
}
mat3 spinBy(vec3 v) {
  float a = length(v);
  if (a < 1e-4) return mat3(1);
  v /= a;
  float c = cos(a), s = sin(a), k = 1. - c;
  return mat3(c + v.x * v.x * k, v.x * v.y * k + v.z * s, v.x * v.z * k - v.y * s,
              v.x * v.y * k - v.z * s, c + v.y * v.y * k, v.y * v.z * k + v.x * s,
              v.x * v.z * k + v.y * s, v.y * v.z * k - v.x * s, c + v.z * v.z * k);
}
// The seven faces of a shard: inside is dot(n, p) < w. Neighbours share their
// cuts, so at rest the pieces fit without a gap.
vec4 cut(int b, int j, float side) {
  float h = barHalf(b), y = (float(j) / float(SEGS) * 2. - 1.) * h;
  vec3 r = rand3(vec3(b, j, 2)) - .5;
  vec3 n = j == 0 || j == SEGS ? vec3(0, 1, 0) : normalize(vec3(r.x * .8, 1, r.y * .5));
  return side * vec4(n, dot(n, vec3(LEAN * y + barX(b), y, 0)));
}
vec4 face(int id, int k) {
  int b = id / 12, j = (id % 12) / 2;
  float side = float(id % 2) * 2. - 1., x = barX(b);
  vec3 n = normalize(vec3(1, -LEAN, 0));
  if (k == 0) return vec4(n, n.x * (x + .1667));
  if (k == 1) return vec4(-n, -n.x * (x - .1667));
  if (k < 4) return vec4(0, 0, k == 2 ? 1 : -1, .2083);
  if (k == 4) return cut(b, j + 1, 1.);
  if (k == 5) return cut(b, j, -1.);
  vec3 r = rand3(vec3(b, j, 9)) - .5;
  vec3 m = normalize(vec3(cos(r.x * 5.), r.y - LEAN * cos(r.x * 5.), sin(r.x * 5.)));
  return side * vec4(m, dot(m, home(id)));
}
float wet = 0.; // 1 while drawing the floor, 2 for what it mirrors
float shutter; // where in the frame's open shutter this pixel looks
struct Hit { float t, near; int id; vec3 n, nFar, p; float edge, broken, row; };
// Exact ray against every shard of one logo, by clipping it to their faces.
void scan(vec3 ro, vec3 rd, int skip, float row, inout Hit hit) {
  float whole = cell(62, 0).x < 1. ? 3. : cell(62, 0).x, mid_ = dot(ro, rd) / dot(rd, rd);
  float outside = length(ro - rd * mid_) - whole;
  if (outside > 0.) return;
  float near = 9.;
  int found = -1;
  for (int id = 0; id < SHARDS; id++) {
    vec4 ball = cell(id, 3);
    vec3 o = ro - ball.xyz;
    float size = ball.w, along = dot(o, rd), reach = dot(o, o) - along * along;
    if (along < 0.) near = min(near, reach);
    if (reach > size * size || along > size || id == skip || -along - size > hit.t) continue;
    vec4 place = cell(id, 0);
    vec3 rest = cell(id, 4).xyz;
    o += cell(id, 1).xyz * shutter;
    mat3 m = spinBy(cell(id, 2).xyz);
    vec3 lo = o * m / place.w + rest, ld = rd * m / place.w;
    float a = -1e3, b = 1e3;
    vec3 na, nb;
    for (int k = 0; k < 7; k++) {
      vec4 f = cell(id, 5 + k);
      float down = dot(f.xyz, ld), t = (f.w - dot(f.xyz, lo)) / (abs(down) < 1e-5 ? 1e-5 : down);
      if (down < 0.) { if (t > a) { a = t; na = f.xyz; } }
      else if (t < b) { b = t; nb = f.xyz; }
    }
    if (a < b && a > 0. && a < hit.t) {
      hit = Hit(a, near, id, na, nb, lo + ld * a, 0., cell(id, 2).w, row);
      found = id;
    }
  }
  hit.near = min(hit.near, near + 2. * smoothstep(-.5, 0., outside));
  if (found < 0) return;
  mat3 m = spinBy(cell(found, 2).xyz);
  int j = (found % 12) / 2;
  if (hit.broken < .02) {
    // A whole bar is one lump of glass: leave by its outside, not by a cut.
    vec3 ld = rd * m;
    float b = 1e3;
    for (int k = 0; k < 6; k++) {
      vec4 f = k < 4 ? cell(found, 5 + k) : k == 4 ? cell(found - found % 12 + 11, 9) : cell(found - found % 12, 10);
      float down = dot(f.xyz, ld), t = (f.w - dot(f.xyz, hit.p)) / max(down, 1e-5);
      if (down > 0. && t < b) { b = t; hit.nFar = f.xyz; }
    }
  }
  // Round the edges a little: that is where metal catches light. Cuts only
  // show once the pieces have parted, so the logo heals to one solid.
  float edge = 1.;
  vec3 lean = hit.n;
  for (int k = 0; k < 7; k++) {
    vec4 f = cell(found, 5 + k);
    bool inner = k == 6 || (k == 4 && j < SEGS - 1) || (k == 5 && j > 0);
    float d = f.w - dot(f.xyz, hit.p) + (inner ? .05 * smoothstep(.12, .03, hit.broken) : 0.);
    if (dot(f.xyz, hit.n) < .999 && d < edge) { edge = d; lean = f.xyz; }
  }
  hit.edge = edge;
  hit.n = m * normalize(mix(hit.n, lean, .5 * smoothstep(.035, 0., edge)));
  hit.nFar = m * hit.nFar;
}
// Into the logo's space, which spins and sways with the bass.
vec3 inside(vec3 v) { v = v * turnY(SPIN); v.x -= SHEAR * v.y; return v; }
vec3 facing(vec3 n) { return normalize(turnY(SPIN) * vec3(n.x, n.y - SHEAR * n.x, n.z)); }

// One logo, or rows of them to the horizon. Rays are in the world.
Hit trace(vec3 ro, vec3 rd, int skip) {
  Hit hit = Hit(1e3, 9., -1, vec3(0), vec3(0), vec3(0), 0., 0., 0.);
  vec3 d = inside(rd);
  int rows = ARMY < 1. ? 1 : wet > 1. ? 4 : 7; // fewer in the floor
  for (int i = 0; i < rows && hit.id < 0; i++) {
    vec3 at = vec3(0);
    if (ARMY > 0.) {
      at.z = -float(i) * APART.y;
      float x = ro.x + rd.x * (at.z - ro.z) / rd.z;
      at.x = floor(x / APART.x + .5) * APART.x;
    }
    scan(inside(ro - at), d, skip, float(i), hit);
  }
  return hit;
}

// Liquid metal: the same four bars, soft enough to run together. The snare
// throws drops off them, and they freeze sharp again.
float goo(vec3 p) {
  float d = 1e3, out_ = burst(snareAge) * (1. - calm), melt = max(MELT, out_ * .9);
  for (int b = 0; b < 4; b++) {
    float h = barHalf(b), punch = float(b) == mod(kicks, 4.) ? exp(-kickAge * 8.) : 0.;
    vec3 q = p - vec3(barX(b) + LEAN * p.y, 0, punch * .9);
    q.x += melt * .13 * sin(p.y * 4.2 + float(b) * 2. + bassTime * 3.);
    q.z += melt * .1 * sin(p.y * 5. - float(b) + midTime * 3.);
    d = smin(d, box(q, vec3(.1667 + .05 * melt, h * (1. - .12 * melt), .2083), mix(.05, .2, melt)), .02 + .5 * melt);
  }
  if (out_ > .01)
    for (int i = 0; i < 9; i++) {
      vec3 r = rand3(vec3(i, snares, 21)) - .5;
      vec3 c = vec3(r.x * 2., r.y * 1.4, 0);
      c += normalize(c * vec3(1, 1, 0) + vec3(r.yz, .55)) * out_ * (.6 + 1.3 * abs(r.z));
      d = smin(d, length(p - c) - (.1 + .22 * abs(r.x)) * min(out_ * 1.5, 1.), .28);
    }
  return d + (.004 + .03 * max(bass - bassSlow, 0.)) * sin(p.x * 5. + bassTime * 5.) * sin(p.y * 4. - bassTime * 4.);
}
float pour(vec3 ro, vec3 rd, int steps, out float near) {
  float along = -dot(ro, rd), reach = 5.3 - dot(ro, ro) + along * along, t;
  near = 9.;
  if (reach < 0. || along < -2.3) return -1.;
  reach = sqrt(reach);
  t = max(along - reach, 0.);
  for (int i = 0; i < steps; i++) {
    float d = goo(ro + rd * t);
    near = min(near, d);
    if (d < .001) return t;
    t += d * .85;
    if (t > along + reach) return -1.;
  }
  return near < .01 ? t : -1.;
}
vec3 gooNormal(vec3 p) {
  vec2 e = vec2(1, -1) * .006;
  return normalize(e.xyy * goo(p + e.xyy) + e.yyx * goo(p + e.yyx) + e.yxy * goo(p + e.yxy) + e.xxx * goo(p + e.xxx));
}

// The room: a wet black floor, a horizon, and slanted lamps like the logo's
// own bars. Dark between hits. Kicks take turns with the lamps; the snare
// lights the whole back wall.
float flare() { return snare * snare * snare * (1. - calm) * step(4., dropAge); }
vec3 sky(vec3 rd) {
  float up = rd.y / max(length(rd.xz), 1e-3), a = atan(rd.x, -rd.z) - LEAN * up;
  float wide = TAU / 18., id = floor(a / wide), x = (fract(a / wide) - .5) * wide;
  float r = rand(vec2(id, 4)), top = .35 + .75 * r;
  float d = max(abs(x) - .05, max(up - top, -up)), lamp = smoothstep(.008, -.004, d);
  float mine = step(.55, rand(vec2(id, kicks))), slam = exp(-max(dropAge - 4., 0.) * 4.) * step(4., dropAge);
  float voice = spec(fract(id * .37)) - specSlow(fract(id * .37));
  float level = .009 + .5 * smoothstep(.12, .4, voice) + (.25 + 2.4 * mine) * kick * kick * kick + 2. * slam;
  // Hats tick along the lamps, one at a time.
  level += .9 * hat * step(abs(mod(id, 6.) - mod(hats * 2., 6.)), .5);
  level *= mix(1., .12, calm);
  vec3 c = ink(r + time * .05) * (lamp * 3.6 + .2 * exp(-max(d, 0.) * 14.) + .12) * level;
  c += ink(.5) * exp(-abs(up) * 30.) * (.05 + .8 * kick) * (1. - .7 * calm);
  c += blaze() * flare() * (ACT == 1. ? 2.4 : 1.7) * exp(-abs(up - .1) * 1.1) * (.55 + .45 * step(0., -rd.z));
  return c;
}
vec3 room(vec3 ro, vec3 rd) {
  if (rd.y > -.002) return sky(rd);
  vec3 q = ro + rd * (FLOOR - ro.y) / rd.y;
  float away = length(q.xz);
  // Wet: reflections smear upright.
  float rough = wet == 1. ? (vnoise(q.xz * vec2(9, 2.5)) - .5) * .16 : 0.;
  vec3 c = sky(normalize(vec3(rd.x + rough * .3, -rd.y + rough * (.3 - rd.y), rd.z))) * (.12 + .75 * pow(1. + rd.y, 4.));
  float ring = exp(-abs(away - .8 - kickAge * 22.) * 1.6) * exp(-kickAge * 5.) * (1. - calm);
  c += ink(kicks * .37) * ring * (.5 + 2.2 * step(.72, fract((q.x - LEAN * q.z) * .9)));
  return c * exp(-away * .04);
}
// Lights only the metal can see: narrow strips that slide along it.
vec3 studio(vec3 rd) {
  vec3 q = turnY(time * .35 + kicks * .25) * rd;
  float slant = q.x - LEAN * q.y;
  vec3 c = vec3(1.4, 1.5, 1.7) * smoothstep(.06, .035, abs(slant - .35)) * step(0., q.z);
  c += hot(.25) * 1.6 * smoothstep(.12, .08, abs(slant + .5)) * step(q.z, .3);
  c += vec3(1.2) * smoothstep(.07, .04, abs(q.y - .55));
  return c * (.45 + 2.2 * kick * kick * (1. - calm) + .5 * calm);
}
`;

export default {
  name: "Broken mirror",
  common,
  simSize: [64, 12],
  sim: `
    vec4 sim(vec2 uv, vec2 p) {
      // Rows: 0 move and size, 1 speed, 2 turn and how broken, 3 the ball it
      // fits in, 4 home, 5 on its faces.
      ivec2 at = ivec2(gl_FragCoord.xy);
      if (at.x == 62) {
        // How far the furthest piece has flown, so most rays can skip them all.
        float whole = 0.;
        for (int i = 0; i < SHARDS; i++) whole = max(whole, length(cell(i, 4).xyz + cell(i, 0).xyz) + .5 * cell(i, 0).w);
        return vec4(whole + .25);
      }
      if (at.x >= SHARDS) return vec4(0);
      int id = at.x, b = id / 12;
      if (at.y > 4) return face(id, at.y - 5);
      if (at.y == 4) return vec4(home(id), 1);
      vec3 c = home(id), r = rand3(vec3(id, 1, 1)) - .5, r2 = rand3(vec3(id, 2, snares)) - .5;
      vec3 move = vec3(0), spin = vec3(0);
      float loud = 1. - calm, size = 1., broken = 0.;

      // A kick punches one bar at the camera. They take turns.
      if (float(b) == mod(kicks, 4.)) move.z += 1.2 * exp(-kickAge * 8.) * loud;

      // A snare strikes one spot and throws what is near. Every fourth, all.
      bool all_ = mod(snares, 4.) == 3. && ARMY < 1.;
      vec3 spot = vec3((rand(snares) - .5) * 1.9, (rand(snares + 50.) - .5) * 1.1, 0);
      float near = all_ ? 1. : smoothstep(1.05, .6, length(c - spot));
      float out_ = burst(snareAge) * near * loud * step(4., dropAge);
      move += normalize((c - spot) * vec3(1, 1, 0) + r2 * .9 + vec3(0, 0, .45)) * out_ * (1. + 1. * abs(r.x + r2.y)) * (all_ ? 1.35 : 1.);
      spin += r2 * 7. * out_;
      broken = max(broken, out_);

      // The drop: everything goes, some of it past the lens, in slow motion.
      if (dropAge < 4.) {
        float d = dropBurst(dropAge);
        vec3 way = normalize(c * vec3(1.1, 1.2, 0) + r * 1.1 + vec3(0, 0, r.z > .1 ? 1.6 : -.2));
        move += way * d * (1.5 + 1.5 * abs(r.y));
        spin += r * 5. * d;
        broken = max(broken, d);
      }

      // Breakdown: each piece slides along its own line of sight from SPOT and
      // grows to match, so from there, and only there, it is still the logo.
      if (calm > .01) {
        float formed = smoothstep(.2, .82, build), s = mix(1., exp2(mix(-1.5, .9, fract(r.x * 7. + r.y))), calm);
        move += SPOT + (c - SPOT) * s - c;
        size *= s;
        vec3 drift = r * vec3(5.5, 3.2, 1.5) + .25 * sin(time * vec3(.5, .4, .3) + r * 40.);
        move += drift * calm * (1. - formed) * s;
        spin += 3. * sin(time * vec3(.31, .23, .27) + r * 40.) * calm * (1. - formed);
        float shake = pow(1. - fract(beat * (build > .6 ? 4. : 2.)), 3.) * build * calm;
        move += (rand3(vec3(id, floor(beat * 4.), 4)) - .5) * .1 * shake;
        broken = max(broken, calm);
      }

      // One bar is torn out, flies through the lens and slams back in.
      if (FLING >= 0. && b == int(FLING)) {
        float f = fract(FLING) * 2.; // beats: wind up, throw, return
        float go = smoothstep(.3, 1.15, f), back = clamp((f - 1.55) / .45, 0., 1.);
        vec3 arm = c - vec3(barX(b), 0, 0), turned = vec3(1.9, .4, -2.6) * go * go;
        vec3 path = vec3(0, 0, -.5 * smoothstep(0., .3, f)) * (1. - go) + (inside(EYE) * 1.25 - vec3(barX(b) - .45, 0, 0)) * go * go;
        if (f > 1.4) { back *= back; path = vec3(0, 5, 0) * (1. - back); turned = vec3(0); }
        move = path + spinBy(turned) * arm - arm;
        spin = turned;
        broken = 0.;
      }
      if (at.y == 0) return vec4(move, size);
      vec3 speed = move - cell(id, 0).xyz;
      speed *= min(1., .2 / max(length(speed), 1e-3));
      if (at.y == 1) return vec4(speed, 0);
      if (at.y == 3) return vec4(c + move, (.34 + .17 * barHalf(b)) * size + .5 * length(speed));
      return vec4(spin, broken);
    }`,
  warp: `vec3 warp(vec2 uv, vec2 p) { return prev(uv); }`,
  draw: `
    vec3 metal(vec3 at, vec3 rd, vec3 n, out vec3 bounce) {
      bounce = reflect(rd, n);
      return room(at, bounce) * 1.6 + studio(bounce) * (ACT == 1. && ARMY < 1. ? 1.9 : 1.);
    }
    // Everything a ray from the eye can meet. t is how far it went.
    vec4 look(vec3 ro, vec3 rd, bool first) {
      float near;
      if (MELT >= 0.) {
        vec3 o = inside(ro), d = inside(rd);
        float k = length(d), t = pour(o, d / k, first ? 60 : 32, near) / k;
        if (t < 0.) return vec4(0, 0, 0, -1. - near);
        vec3 p = o + d * t, n = facing(gooNormal(p)), way;
        vec3 at = ro + rd * t, seen = metal(at, rd, n, way);
        float face = max(dot(n, -rd), 0.);
        // Its own neighbours block some of what it mirrors.
        seen *= .25 + .75 * smoothstep(0., .3, goo(p + inside(way) * .3));
        vec3 film = .5 + .5 * cos(TAU * (face * 1.3 + midTime * .15 + vec3(0, .33, .67)));
        vec3 c = seen * mix(vec3(1), film * 1.9, .5 + .4 * snare) + logoColor(floor(clamp((p.x - LEAN * p.y) / .5833 + 2., 0., 3.))) * kick * kick * .5 * face;
        c += hot(p.y * .3 + snares * .3) * pow(1. - face, 2.5) * (.45 + 2.5 * snare * snare);
        float lane = mix(-1.5, 1.5, mod(hats, 2.) < 1. ? hat : 1. - hat);
        c += vec3(3) * exp(-pow((p.x - LEAN * p.y - lane) * 14., 2.)) * hat * smoothstep(.95, .5, face);
        return vec4(c, t);
      }
      Hit h = trace(ro, rd, -1);
      if (h.id < 0) return vec4(0, 0, 0, -1. - h.near);
      vec3 paint = logoColor(float(h.id / 12)), at = ro + rd * h.t, n = facing(h.n), way;
      float face = max(dot(n, -rd), 0.), rim = pow(1. - face, 5.), light = band(h.id / 12);
      vec3 seen = metal(at, rd, n, way);
      if (first && ARMY < 1. && GLASSY < .5) {
        Hit h2 = trace(at + n * .003, way, h.id);
        if (h2.id >= 0) seen = seen * .15 + (studio(reflect(way, facing(h2.n))) + logoColor(float(h2.id / 12)) * .2) * .8;
      }
      vec3 film = .5 + .5 * cos(TAU * (face * 1.4 + midTime * .2 + vec3(0, .33, .67)));
      vec3 c;
      float line = smoothstep(.026, .006, h.edge), flash = flare();
      if (GLASSY > .5) {
        // Glass: in one face and out of the other, each colour its own way.
        vec3 far = facing(h.nFar), glass;
        for (int i = 0; i < 3; i++) {
          float ior = 1.18 + .09 * float(i);
          vec3 in_ = refract(rd, n, 1. / ior), o = refract(in_, -far, ior);
          if (dot(o, o) < .1) o = reflect(in_, -far);
          glass[i] = (room(at, o) * 1.8 + studio(o) * .8)[i];
        }
        c = glass * mix(vec3(1), paint * 2.4, .45) + seen * (.1 + .9 * rim);
        c += paint * (.03 + .4 * light * light * (.3 + .7 * face) + 1.1 * kick * kick * face) + (paint + .4) * line * (.25 + .5 * kick);
      } else if (ACT > 1.) {
        // Black stone. The fire is in the cracks and along the edges.
        c = seen * (.1 + .9 * rim) * mix(vec3(1), hot(.3), .5);
        c += hot(.1 + h.p.y * .3) * line * (.35 + 2.5 * kick * kick + 3. * h.broken);
        c += hot(.6) * h.broken * (1. - calm) * .5 * (1. - face);
      } else {
        c = seen * mix(vec3(1), film * 1.7, .4 + .3 * mid) + paint * (line * .9 + .12 * face);
      }
      // Hats: one glint races along the edges, there and back in turns.
      float lane = mix(-1.5, 1.5, mod(hats, 2.) < 1. ? hat : 1. - hat);
      float glint = exp(-pow((h.p.x - lane) * 5., 2.)) * hat;
      c += vec3(1.1, 1.15, 1.3) * glint * (line * 12. + rim + .35);
      // The snare lights it from behind: dark pieces, burning edges.
      c = c * (1. - .75 * flash) + mix(blaze(), vec3(1), .6) * line * flash * 3.;
      c += vec3(2) * line * step(.34, snareAge) * exp(-(snareAge - .34) * 28.) * (1. - calm);
      if (ARMY > 0.) {
        // A kick runs down the rows.
        c *= .2 + (ACT > 1. ? .9 : .4) * exp(-pow(kickAge * 16. - h.row, 2.) * .5) + .6 * flash;
        c = mix(c, room(ro, rd), 1. - exp(-h.row * .22));
      }
      return vec4(c, h.t);
    }
    vec4 draw(vec2 uv, vec2 p) {
      vec2 grit = rand2(gl_FragCoord.xy + floor(fract(time * 7.3) * 900.));
      p += (grit - .5) * 1.3 / res.y;
      shutter = grit.x * .4;
      p = turn(ROLL) * p;
      vec3 z = normalize(AIM - EYE), x = normalize(cross(z, vec3(0, 1, 0))), y = cross(x, z);
      vec3 dir = normalize(p.x * x + p.y * y + z * LENS);
      // First what the eye meets, then the logo upside down in the wet floor.
      vec4 seen;
      vec3 c, from = EYE, way = dir;
      for (int i = 0; i < 2; i++) {
        vec4 got = look(from, way, i == 0);
        if (i > 0) {
          if (got.a > 0.) c = mix(c, got.rgb, (.22 + .5 * pow(1. + dir.y, 3.)) * exp(-got.a * .25));
          break;
        }
        seen = got;
        c = got.rgb;
        if (got.a > 0.) break;
        // Dark air close to the metal keeps the shape readable.
        wet = 1.;
        c = room(EYE, dir) * mix(.25, 1., max(smoothstep(.0, .5, -got.a - 1.), max(ARMY, smoothstep(0., .15, flare()))));
        wet = 0.;
        if (dir.y > -.01) break;
        wet = 2.;
        from = EYE + dir * (FLOOR - EYE.y) / dir.y;
        if (length(from.xz) > 6. && ARMY < 1.) break;
        way = normalize(vec3(dir.x, -dir.y, dir.z) + (vnoise(from.xz * vec2(9, 2.5)) - .5) * vec3(.05, .16, 0));
      }
      // A star behind the pieces, growing all through the build.
      float mid_ = dot(-EYE, dir);
      vec3 miss = EYE + dir * mid_;
      float star = calm * (.15 + 1.1 * build * build + .5 * high * (1. - build));
      if (seen.a < 0. || seen.a > mid_)
        c += hot(time * .05) * .012 / (dot(miss, miss) + .003) * star * mid_ * .3;
      return vec4(c, .84 + .16 * max(max(flare(), kick * kick), step(dropAge, .5)));
    }`,
  show: `
    vec3 show(vec2 uv, vec2 p) {
      bool all_ = mod(snares, 4.) == 3.;
      // The hardest snares tear held strips sideways.
      if (all_ && snareAge < .12 && calm < .5) {
        float row = floor(uv.y * (6. + floor(rand(snares) * 9.))), r = rand(vec2(row, snares));
        uv.x += (r > .6 ? r - .8 : 0.) * .5 * (1. - snareAge / .12);
      }
      float hit = (1. - calm) * max(kick * kick, .5 * flare());
      vec2 off = (uv - .5) * (.001 + .022 * hit);
      vec3 c = vec3(prev(uv + off).r, prev(uv).g, prev(uv - off).b);
      c += blur(uv) * (.45 + .8 * hit);
      // Light smears out of the middle on a hit, and is still between them.
      float shaft = .9 * hit + calm * (.25 + .6 * build) + .8 * step(dropAge, 4.) * exp(-dropAge);
      if (shaft > .03) {
        vec2 to = (vec2(.5) - uv) * .035, at = uv;
        at += to * fract(52.98 * fract(dot(gl_FragCoord.xy, vec2(.06711, .00584))));
        vec3 sum = vec3(0);
        for (int i = 0; i < 14; i++) { sum += max(prev(at) - .2, 0.) * (1. - float(i) / 15.); at += to; }
        c += min(sum / 7., 1.6) * shaft;
      }
      // Held breath before the drop: nothing but the star.
      c *= mix(1., smoothstep(.07, .02, length(p)) * 2., BLACK);
      // The drop: white for two frames, then hard negatives on the half beats.
      // One short negative also opens each phrase.
      float dark = 1. - min(luma(c) * 1.5, 1.);
      dark *= dark;
      if (dropAge < .12) c = vec3(1.6) * dark;
      else if (dropAge < 2.1 && fract(dropAge * 2.) < .22)
        c = (dropAge < .7 ? hex(0x2040ff) : dropAge < 1.2 ? hex(0xff1890) : dropAge < 1.7 ? hex(0x7a20ff) : hex(0xff1890)) * 1.8 * dark;
      else if (dropAge > 16. && phrase * 64. < .13 && calm < .3 && on > .5) c = hot(phraseIndex * .3) * 1.4 * dark;
      return c;
    }`,
  each: ({ signal: s }, mem) => {
    // An act lasts a phrase. A drop starts the next one early.
    mem.act ??= s.phraseIndex;
    mem.drops ??= s.drops;
    mem.since ??= s.beat - 32;
    mem.was ??= s.phrase;
    if (
      (s.drops !== mem.drops || s.phrase < mem.was - 0.5) &&
      s.beat - mem.since > 8
    ) {
      mem.act++;
      mem.since = s.beat;
    }
    mem.drops = s.drops;
    mem.was = s.phrase;
    const act = ((mem.act % 3) + 3) % 3;

    // Eight bars: two low and heroic, two circling, two of the army, one
    // straight on, one close. The second eight are mirrored.
    const beats = s.phrase * 64;
    const bar = Math.floor(beats / 4 + 0.01);
    const shot = bar % 8;
    const side = (bar >= 8 ? -1 : 1) * (mem.act % 2 ? -1 : 1);
    const into = (beats % 8) / 8;
    const calm = s.calm > 0.5;
    const falling = s.dropAge < 4;
    const army = !calm && !falling && (shot === 4 || shot === 5);
    const loud = 1 - s.calm;

    // The last two beats of bars 4 and 12 throw a bar through the lens.
    const left = beats % 32;
    const throwing = !calm && !falling && left >= 14 && left < 16;
    const fling = throwing
      ? ((mem.act * 3 + (bar >= 8 ? 2 : 1)) % 4) + ((left - 14) / 2) * 0.999
      : -1;
    const liquid = act === 1 && !calm && !falling && !army && !throwing;
    // Metal runs in the circling shot and sets hard on the bar.
    const run = shot === 2 || shot === 3 ? Math.sin((beats % 4) * 0.785) : 0;

    const swing = Math.sin(s.time * 0.5 + s.bassTime * 0.2);
    let v: number[];
    if (calm) {
      const k = Math.min(1, Math.max(0, (s.build - 0.15) / 0.65));
      const formed = k * k * (3 - 2 * k);
      const nudge =
        (1 - ((s.beat * (s.build > 0.6 ? 2 : 1)) % 1)) ** 3 * 0.1 * s.build;
      const a =
        (1 - formed) * (0.75 + 0.35 * Math.sin(s.time * 0.17)) * side + nudge;
      v = [
        ...[Math.sin(a) * 3.7, -0.3 + 0.7 * (1 - formed)],
        ...[Math.cos(a) * 3.7, 0, 0, 0, 1.75, 0.12 * (1 - formed)],
      ];
    } else if (falling) {
      v = [0, -0.3, 3.7 - 0.14 * s.dropAge, 0, 0, 0, 1.45, 0.04 * s.dropAge];
    } else if (army) {
      const z = 5.4 - 4.6 * (((beats - 16 + 32) % 8) / 8);
      v = [2.2 + 0.4 * swing, 0.7, z, 2.2 - side * 1.1, -0.2, z - 6];
      v.push(1.15, 0.06 * side);
    } else if (shot < 2) {
      // From the floor, looking up at it.
      v = [side * (1.1 - 0.7 * into), -1.25, 2.6, 0, 0.12, 0, 1.45];
      v.push(side * 0.14);
    } else if (shot < 4) {
      const a = side * (into * 1.1 - 0.55);
      v = [Math.sin(a) * 3.9, 0.35, Math.cos(a) * 3.9, 0, -0.05, 0, 1.95, 0];
    } else if (shot === 6) {
      v = [side * 0.5, 0.1, 3.4 - 1.2 * into, 0, 0, 0, 1.55, -0.16 * side];
    } else {
      v = [side * 0.9, -0.5, 1.75, side * 0.2, 0.1, 0, 1.15, 0.22 * side];
    }
    const slam = s.dropAge >= 4 ? Math.exp(-(s.dropAge - 4) * 2) : 0;
    v[6] *= 1 + (0.2 * s.kick * s.kick + 0.35 * slam) * loud;
    v[7] += (s.snares % 2 ? 1 : -1) * s.snare * s.snare * 0.07 * loud;

    const wobble = 0.03 + 0.3 * Math.max(0, s.bass - s.bassSlow);
    return [
      ...v,
      Math.sin((s.beat * Math.PI) / 16) * 0.12 * (calm || falling ? 0 : 1),
      act + (bar >= 8 ? 0.5 : 0),
      Math.sin(s.time * 40) * wobble * loud,
      calm || act === 0 || falling ? 1 : 0,
      army ? 1 : 0,
      fling,
      liquid ? Math.max(0, run) * 0.75 : -1,
      s.due < 1.5 ? 1 : 0,
    ];
  },
} satisfies Scene;
