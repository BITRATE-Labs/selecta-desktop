import { head, library } from "./glsl";

// Pictures arrive finished, so this works on screen colours, not on light.
export type Composite = "base" | "transition" | "trails";

// The driver inlines each texture tap. In a single program this expanded
// the trail coloring inside every transition, even on a fixed screen.
export const mixer = (pass: Composite) =>
  head +
  library +
  `
#line 1
#define KIND int(own[0] + .5)
#define T own[1]
#define GLITCH int(own[2] + .5)
#define FORCE own[3]
#define SEED own[4]
#define FLEW own[5]
#define SOFT own[6]
#define STEPS own[7]
#define DARK own[8]
#define LAND own[9]
#define HARD own[10]
#define DROP own[11]
#define BROKE own[12]
#define MINE own[13]
#define PULL own[14]
#define RATE own[15]
uniform vec3 uFocus[2]; // the round thing in the old picture and in the new one
vec3 screenly(vec3 c) { return 1. - exp(-pow(max(c, 0.), vec3(1. / 2.2)) * 1.35); }
vec3 cellLight(float t) {
  vec3 c = cellTint(cellIn, t);
  return screenly(c / max(max(c.r, max(c.g, c.b)), .05) * 1.7);
}
// These are made of the last picture, which must not take a colour twice.
#define TRAILS ${pass === "trails"}
#define TRANSITIONS ${pass === "transition" ? 1 : 0}
#define FEEDBACK ${pass === "trails" ? 1 : 0}
// A drop breaks the cells of three or four tracks into small ones. Each belongs
// to one track until it lets go, and then it shrinks and the large cell is
// behind it. Whether this pixel is in one, how far to its edge, and how far off
// the picture in it is.
#define SHARDS (BROKE > 0. && dropAge < 9.)
float shard = 0., shardEdge = 1., shardFace = 0.;
vec2 shardOff = vec2(0);
// Returns where to look for the cell of this pixel, among those of the drop if
// it is in a shard.
vec2 shards(vec2 p) {
  const float FINE = 2.3;
  vec2 g = vec2(p.x - LEAN * p.y, p.y) * FINE, base = floor(g), one = vec2(0), two = vec2(0), id = vec2(0);
  float a = 99., b = 99.;
  for (int k = 0; k < 9; k++) {
    vec2 i = base + vec2(k % 3 - 1, k / 3 - 1), s = i + .5 + (rand2(i + DROP * 7.) - .5) * .85;
    float d = dot(g - s, g - s);
    if (d < a) { b = a; two = one; a = d; one = s; id = i; }
    else if (d < b) { b = d; two = s; }
  }
  vec3 dice = rand3(vec3(id, DROP));
  float when = 1.5 + 5. * dice.z, left = (1. - smoothstep(when, when + 2.5, dropAge)) * (1. - uClose);
  shardEdge = (b - a) / (2. * distance(one, two) * FINE) - .3 * (1. - left);
  if (shardEdge <= 0.) return p;
  shard = BROKE;
  shardFace = .06 + .3 * dice.y * dice.y;
  shardOff = (dice.xy - .5) * vec2(.3, .2) * shard;
  one /= FINE;
  return vec2(one.x + LEAN * one.y, one.y) + (dice.xy - .5) * vec2(3.4, 1.7);
}
// Kicks light the cells less and less before a double, or Limit flashing has
// no flash left for the hit.
#define CLOSE uClose
#define KICK (kick * (1. - CLOSE))
// Falls from 1 on every beat. The hit itself, and how near the next one is.
#define BEAT pow(1. - phase, 3.)
#define SLAM exp(-dropAge * 3.)
#define TIGHT smoothstep(8., 0., due)
// Every track lights its own cell. What is lit already is not lit again.
float isLit = 0.;
vec3 lit(vec2 p, vec3 c) {
  vec3 mine = cellLight(p.y * .12);
  float l = luma(c), hit = exp(-dropAge * .45), out_ = res.x / res.y - abs(p.x);
  // A violet is as strong as a green.
  float gain = clamp(sqrt(.6 / max(luma(mine), .05)), 1., 1.45);
  vec3 on_ = mix(mine * (1.6 * gain * pow(l, .92) + .07), vec3(1), smoothstep(.72, 1., l) * .6);
  // Where it is dark the rim still glows, on the beat.
  on_ += mine * exp(-max(out_, 0.) * 2.6) * (.1 + .3 * KICK + .3 * hit) * gain;
  // A shard has a face of its own, also where the picture is black.
  on_ += mine * shard * gain * shardFace * (.25 + .75 * hit);
  return mix(c, on_, uDivision.x * uCell[cellIn].y * mix(.9, 1., hit) * (1. - isLit));
}
vec3 live(vec2 uv, vec3 c) {
  return TRAILS && split() ? min(lit((uv * 2. - 1.) * vec2(res.x / res.y, 1), c), 1.) : c;
}
vec3 old(vec2 uv) { return live(uv, simAt(uv).rgb); }
vec3 new(vec2 uv) { return live(uv, blur(uv)); }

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
// The camera flies into the round thing of the old picture, and the new
// picture is in there. It ends exactly on the new one.
vec3 through(vec2 uv, vec2 p) {
  vec3 A = uFocus[0], B = uFocus[1];
  float e = T * T * (3. - 2. * T), full = 3.4 + length(B.xy);
  // By the clock of a drop the middle of the way is long: no easing there.
  e = mix(e, T, step(.5, FLEW + 1.) * .5 + .5 * step(RATE, .06));
  A.z = clamp(A.z, .05, .4);
  vec2 c = mix(A.xy, B.xy, e), o = p - c;
  float R = A.z * pow(full / A.z, e) * smoothstep(0., .1, T), r = length(o), a = atan(o.y, o.x);
  float ragged = 1. + (.05 + .05 * kick) * snoise(vec3(cos(a) * 1.8, sin(a) * 1.8, time * .6)) * (1. - e);
  R *= ragged * (1. + .05 * kick);
  float d = r - R;
  if (d < 0.) {
    float k = clamp(B.z / A.z, .7, 1.4), deep = -d / R;
    // At the rim it is bent like the bottom of a glass.
    vec2 from = B.xy + o * mix(k, 1., e) * (1. + .35 * exp(-deep * 7.) * (1. - e));
    vec3 n = new(toUv(from));
    return n * (1. - .5 * exp(-deep * 9.) * (1. - e)) + screenly(tintNext(a / TAU) * 2.) * exp(-deep * 24.) * (1. - e) * (.5 + kick);
  }
  // The old one rushes past on all sides.
  float near = pow(A.z / max(R, A.z), .62), streak = .035 + .1 * max(T - .7, 0.);
  vec3 sum = vec3(0);
  float turned = .5 * e * e * exp(-d * 1.5);
  vec2 dir = turn(turned) * o;
  float jump = fract(52.98 * fract(dot(gl_FragCoord.xy, vec2(.06711, .00584))));
  for (int i = 0; i < 6; i++) sum += old(toUv(A.xy + dir * near * (1. - streak * (float(i) + jump) * min(1., .3 + r))));
  vec3 rim = screenly(mix(tintNext(a / TAU), BONE, .35) * 3.);
  return sum / 6. * (1. - .55 * exp(-d * 5.) * e) + rim * (exp(-d * 26.) * (.5 + .9 * kick) + smoothstep(.012, .002, d)) * (1. - .5 * e);
}

// The old picture is liquid and drains into the point where the new one's
// round thing will be.
vec3 pour(vec2 uv, vec2 p) {
  vec2 B = uFocus[1].xy, o = p - B;
  float r = length(o) + 1e-4, a = atan(o.y, o.x), left = 1. - pow(T, 1.45);
  float full = 2.3 + length(B), wave_ = snoise(vec3(cos(a) * 1.3, sin(a) * 1.3, SEED + T * 2.5));
  // Fingers run ahead of the front.
  float finger = pow(.5 + .5 * snoise(vec3(cos(a - 1.2 * T / (r + .3)) * 3.5, sin(a - 1.2 * T / (r + .3)) * 3.5, SEED)), 2.);
  float F = full * left * (1. + (.22 * wave_ - .45 * finger) * smoothstep(0., .25, T) * smoothstep(0., .2, left));
  float d = r - F;
  vec3 light = screenly(mix(tintNext(a / TAU), BONE, .4) * 3.);
  if (d > 0.) return new(uv) * (1. - .6 * exp(-d * 7.) * smoothstep(0., .1, T)) + light * smoothstep(.014, .003, d) * smoothstep(0., .1, T);
  // Deeper in it has turned further, and it is drawn out along the way.
  float small = mix(1., .16, pow(T, 1.6)), wind = 5. * T * T / (r + .28) + 1.4 * T * T;
  vec3 c = vec3(0);
  for (int i = 0; i < 7; i++) {
    float k = float(i) / 6. - .5, w = wind * (1. + .16 * k);
    vec2 q = turn(w) * o / small * (1. + .1 * k * T);
    q += .05 * smoothstep(0., .3, T) * vec2(snoise(vec2(q * 1.6 + SEED)), snoise(vec2(q * 1.6 + 9.)));
    c += old(toUv(B + q));
  }
  c /= 7.;
  // Thick at the lip, and it catches the light.
  float lip = exp(d * 13.) * smoothstep(0., .12, T);
  c = c * (1. + .7 * lip) + light * (.3 * lip + .7 * smoothstep(-.012, -.002, d)) * smoothstep(0., .12, T);
  return c + vec3(1) * exp(-r * r / (.002 + .05 * left)) * smoothstep(.6, .95, T);
}

// The old picture is a pane of glass. Cracks run out from one point, pieces
// tip and fall away, and the last of them fly past.
vec2 corner(vec2 i) {
  vec2 at = i + (rand2(i + SEED) - .5) * .72;
  at.x += .5 * mod(i.y, 2.);
  return vec2(at.x / 1.9 + LEAN * at.y / 2.1, at.y / 2.1);
}
float edgeOf(vec2 q, vec2 a, vec2 b) { vec2 e = b - a; return (e.x * (q.y - a.y) - e.y * (q.x - a.x)) / length(e); }
vec3 shatter(vec2 uv, vec2 p) {
  vec2 hit = (rand2(vec2(SEED, 3)) - .5) * vec2(1.5, .7);
  float fly = clamp((T - .72) / .28, 0., 1.), E = 1. + 2.6 * fly * fly + .5 * fly;
  vec2 base = hit + (p - hit) / E;
  vec2 g = vec2((base.x - LEAN * base.y) * 1.9, base.y * 2.1);
  g.x -= .5 * mod(floor(g.y + .5), 2.);
  vec2 cell = floor(g);
  float best = 0.;
  vec3 c = vec3(0);
  for (int k = 0; k < 18; k++) {
    vec2 i = cell + vec2(k / 2 % 3 - 1, k / 6 - 1);
    vec2 v0 = corner(i), v1 = corner(i + vec2(1, 0)), v2 = corner(i + vec2(1, 1)), v3 = corner(i + vec2(0, 1));
    bool first = k % 2 == 0;
    // Cut on one diagonal or the other.
    if (rand(i + SEED + 7.) > .5) { vec2 t = v0; v0 = v1; v1 = v2; v2 = v3; v3 = t; }
    vec2 a = v0, b = first ? v1 : v2, e = first ? v2 : v3, m = (a + b + e) / 3.;
    vec3 dice = rand3(vec3(i, SEED + float(k % 2)));
    float when = .05 + 1.02 * (.6 * min(length(m - hit) / 2.3, 1.) + .4 * dice.x);
    float age = max(0., (T - when) / max(RATE, .012)), f = smoothstep(0., 1.7, age);
    float s = (1. - f) * (1. - .75 * fly * fly) * (1. + .35 * fly);
    if (s < .02) continue;
    float crack = smoothstep(when - .2, when - .03, T);
    vec2 to = hit + (m - hit) * E + (dice.yz - .5) * .2 * f - vec2(0, .3 * f * f);
    vec2 q = m + turn(-(dice.z - .5) * (4.5 * f + 5. * fly)) * (p - to) / s;
    float in_ = min(edgeOf(q, a, b), min(edgeOf(q, b, e), edgeOf(q, e, a)));
    if (in_ < 0. || s <= best) continue;
    best = s;
    // Each piece is tipped a little its own way, so it shows another spot.
    float tip = crack * .5 + f + fly, light = (dice.x - .5) * tip;
    vec3 got = old(toUv(q + (dice.xy - .5) * .09 * tip));
    got = got * (1. + .9 * light) + max(light, 0.) * .12;
    float line = in_ * s;
    vec3 glint = screenly(mix(tintNext(dice.y), BONE, .6) * 2.5);
    got += glint * (smoothstep(.01, .002, line) * (.35 + .65 * dice.z + kick) + .18 * smoothstep(.04, 0., line)) * crack;
    c = got * (1. - .5 * f);
  }
  if (best > 0.) return c;
  // The new one is a little way behind the glass.
  return new((uv - .5) * (1. + .07 * (1. - T)) + .5) * mix(.75, 1., T);
}

// Broken video. The new picture's light drives blocks of the old one about, and
// block by block the new picture arrives.
vec3 mosh(vec2 uv, vec2 p) {
  vec2 grid = vec2(48, 27), cell = floor(uv * grid), large = floor(cell / 4.);
  float beat4 = floor(beat * 4.);
  float when = .04 + .84 * (.45 * vnoise(cell * .13 + SEED) + .4 * rand(large + SEED) + .15 * rand(cell + SEED));
  if (T > when) {
    // It arrives coarse, a few pixels wide, and sharpens.
    float since = (T - when) / max(RATE, .02), n = since < .25 ? 1. : since < .6 ? 4. : 0.;
    vec2 at = n > 0. ? (floor(uv * grid * n) + .5) / grid / n : uv;
    return new(at) * (1. + .5 * exp(-since * 5.));
  }
  vec2 mid_ = (cell + .5) / grid, e = 2. / grid;
  vec2 slope = vec2(luma(new(mid_ + vec2(e.x, 0))) - luma(new(mid_ - vec2(e.x, 0))), luma(new(mid_ + vec2(0, e.y))) - luma(new(mid_ - vec2(0, e.y))));
  vec2 dice = rand2(large + beat4 * 3.) - .5;
  vec2 way = slope * .012 * smoothstep(0., .5, T) + dice * vec2(.009, .003) * step(.45, rand(large + beat4)) * (.35 + kick) * smoothstep(0., .4, T);
  // A snare shoves whole slabs.
  way.x += (rand(vec2(floor(cell.y / 3.), snares)) - .5) * .035 * snare * snare;
  // Whole pixels only, or a second of this would be a blur.
  vec2 from = uv - round(way * STEPS * res) / res;
  vec3 held = prev(from), live = old(uv);
  float keep = pow(.985, max(STEPS, .5)) * smoothstep(0., .2, T);
  // On a kick colour slips sideways, as it does when only brightness is sent.
  if (kickAge < .05 && rand(large + kicks) > .55) held = vec3(prev(from + vec2(6. / res.x, 0)).r, held.g, prev(from - vec2(6. / res.x, 0)).b);
  return mix(live, held, keep);
}

vec3 both(vec2 uv, vec2 p) {
#if TRANSITIONS
  if (KIND == 1) return melt(uv, p);
  if (KIND == 2) return tear(uv, p);
  if (KIND == 6) return through(uv, p);
  if (KIND == 7) return pour(uv, p);
  if (KIND == 8) return shatter(uv, p);
#elif FEEDBACK
  if (KIND == 3) return dissolve(uv, p);
  if (KIND == 9) return mosh(uv, p);
#else
  // A manual change before the first transition is ready still fades.
  if (KIND != 0 && KIND != 10) return mix(old(uv), new(uv), T);
#endif
  if (KIND == 10 && FLEW < 0.) return old(uv);
  return new(uv);
}
// A double, before it hits: the new picture comes in from the outside of every
// cell, lit in its own track's colour. They squeeze what is left between them
// and slam together on the hit.
vec3 closing(vec2 uv, vec2 p) {
  float wide = 2. * res.x / res.y * uCell[cellIn].z + LEAN + .15;
  float gap = wide * (1. - pow(CLOSE, .8)) * (1. + .16 * BEAT * CLOSE) + .05 * KICK * step(CLOSE, .97), d = cellFlat - gap;
  // Straight in from the middle of its outer edge.
  vec2 way = cellRay(.5 * (uCell[cellIn].x + ((cellIn & 3) < 3 && uCell[cellIn + 1].z > 0. ? uCell[cellIn + 1].x : 1.)));
  vec3 mine = cellLight(p.y * .12);
  if (d > 0.) {
    // It carries its part of the new picture in with it.
    vec3 c = new(toUv(p - way * gap));
    // Called off on the way, the colour lets go again.
    isLit = KIND == 10 ? smoothstep(1., .85, T) : 1.;
    float ribs = smoothstep(.34, .1, abs(fract(d * 4. - beat * .5) - .5)) * exp(-d * .9);
    // With more borders more of the picture has moved just before the hit. It
    // stays dimmer, or Limit flashing has nothing left for it.
    vec3 on_ = (1. - .65 * uMeet.w * CLOSE) * mine * (.07 + 1.6 * luma(c) + (.25 + .5 * BEAT) * ribs * ribs + exp(-d * 12.) * (.55 + .5 * KICK));
    return mix(c, mix(on_, vec3(1), smoothstep(.8, 1., luma(c)) * .5) + vec3(1) * smoothstep(.014, .003, d), isLit);
  }
  // What is between them is pressed thin, and bulges. Pictures made of the
  // last one must stay where they are.
  if (!TRAILS) {
    float x = cellFlat / gap, thin = mix(1., .55, CLOSE * CLOSE);
    p += way * (x * mix(wide, (wide - LEAN - .3) * thin, smoothstep(0., .25, CLOSE)) - cellFlat);
    p.y *= 1. - .15 * CLOSE * (1. - x * x);
  }
  // It gets its own colours back, so that it stands out from the new one.
  isLit = .75 * smoothstep(0., .5, CLOSE);
  return both(toUv(p), p) * (1. - .35 * CLOSE) + mine * exp(d * 14.) * .7 * (.5 + KICK);
}
// What goes on top of the cells: their borders, which are the sound itself, the
// point where three or four of them meet, and the edges of the shards.
vec3 seams(vec2 p, vec3 c) {
  float px = 1.5 / res.y, far = length(p - cellMeet()), hit = exp(-dropAge * .45), whole = 1. - shard;
  float wide = .007 + .03 * uMeet.w * KICK * exp(-far * 5.) + .016 * SLAM;
  float line = smoothstep(wide + px, .3 * wide, cellEdge) * whole * (1. - .6 * CLOSE), on_ = uDivision.y * max(uCell[cellIn].y, uCell[cellBy].y);
  vec3 mine = cellLight(p.y * .12), white = mix(mine, vec3(1), .6);
  float meet = uMeet.w * whole * (exp(-far * 22.) * (.35 + 1.4 * KICK) + exp(-far * 5.) * .4 * KICK * KICK + exp(-far * 2.5) * .8 * SLAM);
  line = max(line, shard * smoothstep(.006 + .014 * SLAM + px, .002, shardEdge) * (.35 + .65 * hit));
  if (TRAILS) return max(c, white * max(line, meet) * .8 * on_);
  return c + on_ * (white * (line + meet) + mine * whole * smoothstep(0., .2, uCell[cellIn].z) * exp(-cellEdge * mix(11., 24., TIGHT)) * (.18 + .4 * KICK + .5 * hit + .5 * TIGHT * BEAT));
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
    // Big blocks repeat their neighbours, some in negative in the logo's colours.
    vec2 grid = vec2(8, 4.5) * (tick < 2. ? 1. : 2.), cell = floor(uv * grid);
    vec3 r = rand3(vec3(cell, SEED + tick));
    if (r.x > 1. - .55 * f) {
      uv += (floor(r.yz * 5.) - 2.) / grid;
      vec3 c = new(floor(uv * res / 6.) * 6. / res);
      return r.y > .7 ? screenly(brand(r.z) * 2.5) * (1. - luma(c)) : c;
    }
    return new(uv);
  }
  if (GLITCH == 3) {
    // The same picture 2 x 2, then 3 x 3, then back.
    float n = tick < 1. ? 2. : tick < 3. ? 3. : 1.;
    vec2 cell = floor(uv * n);
    vec3 c = new(fract(uv * n));
    return mod(cell.x + cell.y, 2.) > .5 && n > 1. ? c.bgr * 1.25 : c;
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
  c = mix(c, sum / 7.5, f);
  // In the new track's colour when it lands in its own scene, else in one of
  // the worn logo's colours, the next one each time.
  vec3 hue = MINE > 1.5 ? cellTint(int(MINE) - 2, uv.x) : MINE > .5 ? tintNow(uv.x) : brand(DROP * .25);
  // A grey one would only look like fog: take the logo's first colour.
  if (min(hue.r, min(hue.g, hue.b)) > .45 * max(hue.r, max(hue.g, hue.b))) hue = uInk[0];
  hue = screenly(hue / max(hue.r, max(hue.g, hue.b)));
  // A scene that was opening is already the news: brightest at the rim, where
  // the old picture flies out, so the change stays in sight.
  if (KIND > 0) f *= mix(.45, 1., smoothstep(.3, 1.7, length(p)));
  // Every third is thrown out in blades.
  float blade = mod(DROP, 3.) == 2. ? .72 + .28 * sign(sin(a * 9. + DROP + LAND * 5.)) : 1.;
  vec3 light = mix(hue, vec3(1), exp(-LAND * 9.)) * blade;
  // A front runs out through the flood and leaves the picture behind it.
  float in_ = smoothstep(.25, -.25, length(p) - LAND * 3.2 + .1);
  // The scene that lands has to be seen in it, from the first picture on.
  return 1. - (1. - clamp(c, 0., 1.)) * (1. - light * f * mix(.56, .32, in_));
}

out vec4 outColor;
void main() {
  vec2 p = (vUv * 2. - 1.) * vec2(res.x / res.y, 1.) * (1. + PULL), at = p;
  bool parted = split() || SHARDS;
  if (parted) {
    // Before a double the borders are pulled taut.
    vec2 q = SHARDS ? shards(p) : p;
    cellsAt(q, shard > 0. ? 0. : 1. - CLOSE, int(shard > 0.));
    // Each one is a pane of glass, thick at its edge.
    if (!TRAILS) p += shardOff + uDivision.y * cellOff * exp(-cellFlat * 12.) * .05 * (1. - shard) * smoothstep(0., .1, uCell[cellIn].z);
  }
  vec2 uv = toUv(p);
  vec3 c = FORCE > 0. ? broken(uv, p) : CLOSE > 0. && split() ? closing(uv, p) : both(uv, p);
  c *= 1. - DARK * (1. - .6 * CLOSE);
  if (LAND >= 0.) c = land(uv, p, c);
  if (parted) c = seams(at, TRAILS ? c : lit(at, c));
  // Turned down, the picture changes more slowly and never as far.
  if (SOFT < .999) c = mix(prev(vUv), c, 1. - pow(1. - mix(.1, 1., SOFT * SOFT), max(STEPS, .5)));
  outColor = vec4(clamp(c, 0., 1.), 1);
}`;
