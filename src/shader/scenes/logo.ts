// Broken mirror: the logo as one solid that music breaks. A snare strikes it
// off-centre and it bursts along its own slant. The pieces hang where they are
// for a bar, and the next snare plays it backwards. The room is black, with
// bone-white slats. The logo's colours are only inside the glass, where it
// bends the light. Phrases move between three acts: glass, steel, and black
// stone with light in the cracks. In a breakdown the shards hang at many depths
// and only line up as the logo from one spot, which the camera reaches as the
// build ends.
import type { Scene } from "../scene";

const common = `
const int SEGS = 6, SHARDS = 48; // four columns of twelve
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
// The blow that broke it, and how far out its pieces are.
#define BLOW floor(own[14])
#define OUT fract(own[14])
#define BLACK own[15]
// Where the scattered shards of a breakdown line up as the logo.
const vec3 SPOT = vec3(0, -.3, 3.7);
#define APART vec2(logoHalf.x * 2. + 1.7, 4.6) // between the logos of the army

// The room has light and no colour. Colour belongs to the logo.
vec3 ink(float t) { return BONE * (.75 + .25 * sin(t * TAU)); }
vec3 blaze() { return BONE * 1.3; }
vec4 cell(int id, int row) { return texelFetch(uSim, ivec2(id, row), 0); }
float band(int b) { return b == 0 ? bass : b == 1 ? spec(.35) : b == 2 ? mid : high; }
float barHalf(int b) { return OWN ? logoHalf.y + .03 : uBars[b] / 12. * (.9 + .25 * band(b)); }
// The DJ's logo is cut from one sheet, so its columns touch.
float barWide() { return OWN ? (logoHalf.x + LEAN * logoHalf.y) * .25 : .1667; }
float barX(int b) { return OWN ? (float(b) * 2. - 3.) * barWide() : float(b) * .5833 - .875; }
float barDeep() { return OWN ? .25 : .2083; }
// How far out the pieces are in the four slow beats after a drop.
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
  if (k == 0) return vec4(n, n.x * (x + barWide()));
  if (k == 1) return vec4(-n, -n.x * (x - barWide()));
  if (k < 4) return vec4(0, 0, k == 2 ? 1 : -1, barDeep());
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
    if (OWN && a < b && b > 0.) {
      // The piece is what is left of the DJ's logo inside these faces.
      a = max(a, 0.);
      bool cutFace = true;
      float d = logoSdf(lo + ld * a);
      for (int i = 0; i < 28 && d > .003 && a < b; i++) { a += max(d, .004) * place.w; cutFace = false; d = logoSdf(lo + ld * a); }
      if (a >= b) continue;
      if (!cutFace) na = vec3(0);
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
  if (OWN) {
    if (dot(hit.n, hit.n) < .5) hit.n = logoNormal(hit.p);
    hit.nFar = normalize(vec3(rand3(vec3(found, 1, 1)).xy * .5 - .25, -1));
  } else if (hit.broken < .02) {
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
  float edge = OWN ? max(-ownFlat(hit.p.xy), abs(.2 - abs(hit.p.z))) : 1.;
  vec3 lean = hit.n;
  for (int k = 0; k < 7; k++) {
    vec4 f = cell(found, 5 + k);
    bool inner = k == 6 || (OWN && k < 2) || (k == 4 && j < SEGS - 1) || (k == 5 && j > 0);
    float d = f.w - dot(f.xyz, hit.p) + (inner ? .05 * smoothstep(.12, .03, hit.broken) : 0.);
    if (dot(f.xyz, hit.n) < .999 && d < edge && !(OWN && (k == 2 || k == 3))) { edge = d; lean = f.xyz; }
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
  int rows = ARMY <= 0. ? 1 : wet > 1. ? 4 : 7; // fewer in the floor
  for (int i = 0; i < rows && hit.id < 0; i++) {
    vec3 at = vec3(0);
    if (ARMY > 0.) {
      at.z = -float(i) * APART.y;
      float x = ro.x + rd.x * (at.z - ro.z) / rd.z;
      at.x = floor(x / APART.x + .5) * APART.x;
    }
    // The copies are told apart from the one that was always there.
    scan(inside(ro - at), d, skip, float(i) + .25 * step(.1, abs(at.x)), hit);
  }
  return hit;
}

// The room: a wet black floor, a horizon, and slanted lamps like the logo's
// own bars. Dark between hits. Kicks take turns with the lamps; the snare
// lights the whole back wall.
float flare() { return .8 * snare * snare * snare * (1. - calm) * step(4., dropAge); }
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
  vec3 c = ink(r) * (lamp * 3.6 + .06 * exp(-max(d, 0.) * 24.)) * level;
  c += ink(.5) * exp(-abs(up) * 60.) * (.04 + .5 * kick) * (1. - .7 * calm);
  c += blaze() * flare() * 1.3 * exp(-abs(up - .1) * 1.1) * step(.42, fract(a / wide * .5)) * (.35 + .45 * step(0., -rd.z));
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
  c += BONE * 1.6 * smoothstep(.12, .08, abs(slant + .5)) * step(q.z, .3);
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

      // The blow lands off-centre and runs along the slant. Every fourth takes
      // the whole thing down.
      bool all_ = mod(BLOW, 4.) == 3. && ARMY <= 0.;
      vec3 spot = vec3((mod(BLOW, 2.) < 1. ? -.55 : .5) * logoHalf.x, (rand(BLOW + 50.) - .5) * logoHalf.y, 0);
      spot.x += LEAN * spot.y;
      vec3 from = c - spot;
      float across = abs(from.x - LEAN * from.y), near = all_ ? 1. : smoothstep(.95, .45, across);
      float out_ = OUT * near * loud * step(4., dropAge), up_ = sign(from.y + .2 * r.y);
      r2 = rand3(vec3(id, 2, BLOW)) - .5;
      move += (normalize(vec3(LEAN, 1, 0) * up_ * .9 + from * vec3(.9, .5, 0) + r2 * .8 + vec3(0, 0, .5)) * (.6 + 1.1 * abs(r.x + r2.y))) * out_ * 1.5;
      spin += r2 * 6. * out_;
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
      if (at.y == 3) return vec4(c + move, (OWN ? length(vec3(barWide() + .12 * barHalf(b), barHalf(b) * .3, .25)) : .34 + .17 * barHalf(b)) * size + .5 * length(speed));
      return vec4(spin, broken);
    }`,
  warp: `vec3 warp(vec2 uv, vec2 p) { return prev(uv); }`,
  draw: `
    vec3 metal(vec3 at, vec3 rd, vec3 n, out vec3 bounce) {
      bounce = reflect(rd, n);
      return room(at, bounce) * 1.6 + studio(bounce) * (ACT == 1. ? mix(1.7, 1., ARMY) : 1.);
    }
    // The light a ray brings back from where it met a piece. other is what the
    // mirror there shows: a second piece, if its id is not below zero.
    vec3 shade(vec3 ro, vec3 rd, Hit h, Hit other) {
      vec3 paint = OWN ? logoPaint(h.p.xy) : logoColor(float(h.id / 12)), at = ro + rd * h.t, n = facing(h.n), way;
      float face = max(dot(n, -rd), 0.), rim = pow(1. - face, 5.), light = band(h.id / 12);
      vec3 seen = metal(at, rd, n, way);
      if (other.id >= 0) seen = seen * .15 + (studio(reflect(way, facing(other.n))) + BONE * .1) * .8;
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
        c = glass * paint * 2.6 + seen * (.08 + .9 * rim);
        c += paint * (.1 + .5 * light * light * (.3 + .7 * face) + 1.2 * kick * kick * face) + (paint + .5) * line * (.3 + .6 * kick);
      } else if (ACT > 1.) {
        // Black stone. The fire is in the cracks and along the edges.
        c = seen * (.1 + .9 * rim) * vec3(1);
        c += paint * line * (.6 + 3. * kick * kick + 3. * h.broken);
        c += paint * h.broken * (1. - calm) * .7 * (1. - face);
      } else {
        c = seen + BONE * line * .5;
      }
      // Hats: one glint races along the edges, there and back in turns.
      float lane = mix(-1.5, 1.5, mod(hats, 2.) < 1. ? hat : 1. - hat);
      float glint = exp(-pow((h.p.x - lane) * 5., 2.)) * hat;
      c += vec3(1.1, 1.15, 1.3) * glint * (line * 12. + rim + .35);
      // The snare lights it from behind: dark pieces, burning edges.
      c = c * (1. - .75 * flash) + mix(blaze(), vec3(1), .6) * line * flash * 3.;
      c += vec3(2) * line * step(kickAge, .1) * .25 * (1. - calm);
      if (ARMY > 0.) {
        // A kick runs down the rows.
        c *= mix(1., .2 + (ACT > 1. ? .9 : .4) * exp(-pow(kickAge * 16. - h.row, 2.) * .5) + .6 * flash, ARMY);
        c = mix(c, room(ro, rd), 1. - exp(-h.row * .22) * (h.row > .1 ? ARMY : 1.));
      }
      return c;
    }
    vec4 draw(vec2 uv, vec2 p) {
      vec2 grit = rand2(gl_FragCoord.xy + floor(fract(time * 7.3) * 900.));
      p += (grit - .5) * 1.3 / res.y;
      shutter = grit.x * .4;
      p = turn(ROLL) * p;
      vec3 z = normalize(AIM - EYE), x = normalize(cross(z, vec3(0, 1, 0))), y = cross(x, z);
      vec3 dir = normalize(p.x * x + p.y * y + z * LENS);
      // What the eye meets, and then one more look: what is mirrored there, or
      // the logo upside down in the wet floor. trace costs most of the time to
      // compile, so it is called in one place, in a loop nobody can unroll.
      vec3 c = vec3(0), from = EYE, way = dir, ro = EYE, rd = dir;
      Hit h, other;
      other.id = -1;
      float seen = -1.;
      bool below = false;
      for (int i = 0; i < (drops < -1. ? 3 : 2); i++) {
        Hit got = trace(ro, rd, i > 0 && !below ? h.id : -1);
        if (i > 0) {
          if (below) h = got; else other = got;
          break;
        }
        h = got;
        if (got.id >= 0) {
          seen = got.t;
          if (ARMY > 0. || GLASSY > .5) break;
          vec3 n = facing(got.n);
          ro += rd * got.t + n * .003;
          rd = reflect(rd, n);
          continue;
        }
        // Dark air close to the metal keeps the shape readable.
        wet = 1.;
        c = room(EYE, dir) * mix(.25, 1., max(smoothstep(.0, .5, got.near), max(ARMY, smoothstep(0., .15, flare()))));
        wet = 0.;
        if (dir.y > -.01) break;
        from = EYE + dir * (FLOOR - EYE.y) / dir.y;
        if (length(from.xz) > 6. && ARMY <= 0.) break;
        wet = 2.;
        below = true;
        way = normalize(vec3(dir.x, -dir.y, dir.z) + (vnoise(from.xz * vec2(9, 2.5)) - .5) * vec3(.05, .16, 0));
        ro = from;
        rd = way;
      }
      if (h.id >= 0) c = mix(c, shade(from, way, h, other), below ? (.22 + .5 * pow(1. + dir.y, 3.)) * exp(-h.t * .25) : 1.);
      // A slit of light behind the pieces, on the slant. The build opens it.
      float mid_ = dot(-EYE, dir);
      vec3 miss = EYE + dir * mid_;
      float slit = abs(miss.x - LEAN * miss.y), open = .01 + .25 * build * build * build;
      if (seen < 0. || seen > mid_)
        c += BONE * calm * (smoothstep(open, open * .6, slit) * (.6 + 1.6 * build) + .02 / (slit + .02) * (.3 + build)) * smoothstep(2.6, .4, abs(miss.y));
      return vec4(c, .84 + .16 * max(max(flare(), kick * kick), step(dropAge, .5)));
    }`,
  show: `
    vec3 show(vec2 uv, vec2 p) {
      bool all_ = mod(snares, 4.) == 3.;
      // The hardest snares tear held strips sideways.
      if (all_ && snareAge < .12 && calm < .5) {
        float row = floor((uv.y + (uv.x - .5) * .5) * (6. + floor(rand(snares) * 9.))), r = rand(vec2(row, snares));
        uv.x += (r > .6 ? r - .8 : 0.) * .5 * (1. - snareAge / .12);
      }
      float hit = (1. - calm) * max(kick * kick, .5 * flare());
      vec2 off = (uv - .5) * (.001 + .022 * hit);
      vec3 c = vec3(prev(uv + off).r, prev(uv).g, prev(uv - off).b);
      c += blur(uv) * (.45 + .8 * hit);
      // Light smears along the slant on a hit, and is still between them.
      float shaft = .8 * hit + calm * .5 * build + .8 * step(dropAge, 4.) * exp(-dropAge);
      if (shaft > .03) {
        vec2 to = vec2(LEAN * res.y / res.x, 1.) * .022;
        vec3 sum = vec3(0);
        float jump = fract(52.98 * fract(dot(gl_FragCoord.xy, vec2(.06711, .00584))));
        for (int i = -7; i < 7; i++) sum += max(prev(uv + to * (float(i) + jump)) - .35, 0.) * (1. - abs(float(i)) / 8.);
        c += min(sum / 9., 1.2) * shaft;
      }
      // Held breath before the drop: a slit of light through all of it.
      c += BONE * smoothstep(.02, .005, abs(p.x - LEAN * p.y)) * 1.5 * BLACK;
      // The drop: white for two frames, then hard negatives on the half beats.
      // One short negative also opens each phrase.
      float dark = 1. - min(luma(c) * 1.5, 1.);
      dark *= dark;
      if (dropAge < .12) c = vec3(1.6) * dark;
      else if (dropAge < 2.1 && fract(dropAge * 2.) < .22)
        c = (dropAge < 1.2 ? BONE : ALARM) * 1.6 * dark;
      else if (dropAge > 16. && phrase * 64. < .13 && calm < .3 && on > .5) c = BONE * 1.4 * dark;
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
    // It turns to another stuff only while it is in pieces.
    mem.worn ??= mem.act;

    // Eight bars: two low and heroic, two circling, two of the army, one
    // straight on, one close. The second eight are mirrored.
    const beats = s.phrase * 64;
    const bar = Math.floor(beats / 4 + 0.01);
    const shot = bar % 8;
    const side = (bar >= 8 ? -1 : 1) * (mem.act % 2 ? -1 : 1);
    const into = (beats % 8) / 8;
    const calm = s.quiet;
    const falling = s.dropAge < 4;
    const army = !calm && !falling && (shot === 4 || shot === 5);
    const loud = 1 - s.calm;

    // The last two beats of bars 4 and 12 throw a bar through the lens.
    const left = beats % 32;
    const throwing = !calm && !falling && left >= 14 && left < 16;
    const fling = throwing
      ? ((mem.act * 3 + (bar >= 8 ? 2 : 1)) % 4) + ((left - 14) / 2) * 0.999
      : -1;
    // A snare breaks it, it hangs for a bar, and the next snare after that
    // takes the blow back. It rests whole for two beats before it breaks again.
    if (s.snares !== mem.snares) {
      const was = s.beat - (mem.struckAt ?? -99);
      if (mem.out && was > 3.5) [mem.out, mem.struckAt] = [0, s.beat];
      else if (!mem.out && was > 2 && !calm && !falling) {
        [mem.out, mem.struckAt] = [1, s.beat];
        mem.blow = ((mem.blow ?? 0) + 1) % 64;
        mem.worn = mem.act;
      }
      mem.snares = s.snares;
      mem.struck = s.time;
    }
    if (calm || falling) mem.worn = mem.act;
    const act = ((mem.worn % 3) + 3) % 3;
    if (calm || falling || army || throwing) mem.out = 0;
    const age = s.time - (mem.struck ?? -9);
    // Out in three frames, then it only creeps. Back is the same, reversed.
    const flown =
      0.8 * (1 - Math.exp(-(age + 0.012) * 40)) + 0.05 * Math.min(age, 3);
    if (mem.out) mem.far = flown;
    const back = Math.max(0, 1 - age / 0.3);
    const out = mem.out ? flown : (mem.far ?? 0) * (1 - (1 - back) ** 3);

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
    // A camera has weight: from one shot to the next it swings over.
    const dt = Math.min(0.1, Math.max(0, s.time - (mem.t ?? -9)));
    if (mem.t === undefined || s.time - mem.t > 0.5)
      v.forEach((to, i) => ([mem["c" + i], mem["w" + i]] = [to, 0]));
    mem.t = s.time;
    for (let k = 0; k < 8; k++)
      v.forEach((to, i) => {
        const at = "c" + i,
          by = "w" + i;
        mem[by] += ((25 * (to - mem[at]) - 9 * mem[by]) * dt) / 8;
        mem[at] += (mem[by] * dt) / 8;
      });
    v = v.map((_, i) => mem["c" + i]);
    mem.army = army
      ? Math.min(1, (mem.army ?? 0) + dt * 1.5)
      : Math.max(0, (mem.army ?? 0) - dt * 1.5);
    const slam = s.dropAge >= 4 ? Math.exp(-(s.dropAge - 4) * 2) : 0;
    v[6] *= 1 + (0.2 * s.kick * s.kick + 0.35 * slam) * loud;
    v[7] += (s.snares % 2 ? 1 : -1) * s.snare * s.snare * 0.07 * loud;

    const wobble = 0.03 + 0.3 * Math.max(0, s.bass - s.bassSlow);
    return [
      ...v,
      Math.sin((s.beat * Math.PI) / 16) * 0.12 * (calm || falling ? 0 : 1),
      act + (bar >= 8 ? 0.5 : 0),
      Math.sin(s.time * 40) * wobble * loud,
      act === 0 || (calm && act !== 1) || falling ? 1 : 0,
      mem.army,
      fling,
      (mem.blow ?? 0) + Math.min(0.98, out),
      s.due < 1.5 ? 1 : 0,
    ];
  },
} satisfies Scene;
