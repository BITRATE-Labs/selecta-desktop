// One screen's worth of shaders: a fixed scene, or whatever the director says.
// When two scenes meet, a glitch hits or the intensity is down, one more pass
// mixes the finished pictures. Otherwise a scene goes out as it is.
import {
  buffer,
  compile,
  context,
  contextAge,
  drop,
  inkOf,
  roomOf,
  listenIn,
  Meter,
  pass,
  present,
  Run,
  sample,
  settle,
  strained,
  triangle,
  wearsOwn,
  type Buffer,
  type Program,
} from "./engine";
import { Body } from "./body";
import { MELT, TRAVELS, type Plan } from "./director";
import { head, library } from "./glsl";
import type { Scene } from "./scene";
import { wearTints } from "./tint";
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
#define FLEW own[5]
#define SOFT own[6]
#define STEPS own[7]
#define DARK own[8]
#define LAND own[9]
#define HARD own[10]
#define DROP own[11]
#define SEEP own[12]
#define MINE own[13]
#define PULL own[14]
#define RATE own[15]
uniform vec3 uFocus[2]; // the round thing in the old picture and in the new one
vec3 screenly(vec3 c) { return 1. - exp(-pow(max(c, 0.), vec3(1. / 2.2)) * 1.35); }
vec3 sideLight(float side, float t) {
  vec3 c = tintSide(side, t);
  return screenly(c / max(max(c.r, max(c.g, c.b)), .05) * 1.7);
}
// These are made of the last picture, which must not take a colour twice.
#define TRAILS (KIND == 3 || KIND == 9)
float seamAt(vec2 p) { return pairSeam(p) - .16 * wave(p.y * .5 + .5) * (.4 + bass); }
// From the hit of a double on both tracks play, and each keeps its side: the
// picture is lit in two colours.
vec3 doubled(vec2 p, vec3 c) {
  vec3 mine = sideLight(seamAt(p), p.y * .12);
  float l = luma(c), hit = exp(-dropAge * .45), out_ = res.x / res.y - abs(p.x);
  // A violet is as strong as a green.
  float gain = clamp(sqrt(.6 / max(luma(mine), .05)), 1., 1.45);
  vec3 on_ = mix(mine * (1.6 * gain * pow(l, .92) + .05), vec3(1), smoothstep(.72, 1., l) * .6);
  // Where it is dark the sides still glow, on their own beat.
  on_ += mine * exp(-max(out_, 0.) * 2.6) * (.1 + .3 * kick + .3 * hit) * gain;
  return mix(c, on_, uPair.x * mix(.78, 1., hit));
}
vec3 live(vec2 uv, vec3 c) {
  return TRAILS && uPair.x > 0. ? min(doubled((uv * 2. - 1.) * vec2(res.x / res.y, 1), c), 1.) : c;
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
// The logo flies at the camera, and the new picture is inside it.
vec3 wipe(vec2 uv, vec2 p) {
  // Aim for the middle of a bar, not the gap between two.
  float size = bodyScale();
  vec2 q = bodyAt(p) + logoAim * smoothstep(.7, 3., size);
  float d = logoFlat(q) * size, near = smoothstep(.2, 6., size);
  vec3 mine = logoPaint(q);
  vec2 push = uv + (uv - .5) * -.45 * near;
  vec3 outside = old(push) * (1. - .45 * smoothstep(0., .12, T)) + screenly(mine * 2.) * exp(-max(d, 0.) * 9.) * .5 * bodyLit;
  vec3 inside = new(mix((uv - .5) * (1.25 - .25 * T) + .5, uv, T));
  // Its letters stay on it until it is too close to read.
  if (OWN) inside = mix(inside, screenly(mine * 2.2), ownDetail(q) * smoothstep(1.6, .8, size));
  float rim = exp(-abs(d) * (90. - 60. * near));
  return mix(outside, inside, smoothstep(.003, -.003, d) * bodyLit) + screenly(mix(mine, BONE, .5) * 2.) * rim * bodyLit * (1. - near);
}

// The next scene shows through the logo as its drop nears. The logo is the one
// that was there already, or it came from far off; its strokes swell, they
// thump with the kick, and the hit throws them open.
float swell() {
  float open = min(T / .35, 1.), late = smoothstep(.35, .75, T), fly = max(T - .75, 0.) * 4.;
  return (.03 + .025 * kick) * open * open - .03 * (1. - min(open * 5., 1.)) + (.2 + .06 * kick) * late * late + 5. * fly * fly;
}
// The old picture as it is blown away: streaks out of the middle.
vec3 blown(vec2 uv, float f) {
  vec3 c = vec3(0);
  for (int i = 0; i < 7; i++) c += old(.5 + (uv - .5) / (1. + f * (1.2 + .22 * float(i))));
  return c / 7.;
}
vec3 grow(vec2 uv, vec2 p) {
  float open = min(T / .35, 1.), fly = max(T - .75, 0.) * 4., more = swell();
  vec2 q = bodyAt(p);
  float d = logoFlat(q) * bodyScale() - more;
  vec3 paint = logoPaint(q), edge = screenly(mix(tintNext(p.x * .3), paint, .35) * 3.);
  if (d < 0.) {
    vec3 c = new((uv - .5) * (1.12 - .12 * max(open, fly)) + .5);
    // However dark the new scene winds up, the logo stays a window.
    c = 1. - (1. - clamp(c, 0., 1.)) * (1. - edge * .12 * open * (1. - fly));
    // Letters inside the logo stand on it, or its name could not be read.
    if (OWN) c = mix(c, screenly(paint * 2.2), ownDetail(q) * bodyLit * (1. - fly) * (1. - .7 * smoothstep(.35, .7, T)));
    return c + edge * smoothstep(-.03, 0., d) * (.4 + .6 * kick) * (1. - fly);
  }
  vec3 c = fly > 0. ? blown(uv, fly) : old(uv + normalize(p + 1e-4) * .02 * exp(-d * 12.) * open);
  // The old one sinks and pales a little, so the eye goes to the new one.
  c = mix(c, vec3(luma(c)), .4 * open) * (1. - .5 * open);
  return c + edge * (exp(-d * 22.) * (.35 + .7 * kick) + .9 * smoothstep(.012, .003, d)) * smoothstep(0., .1, open);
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

// The logo over everything: it fills like a glass, and is drawn in light.
vec3 wear(vec2 p, vec3 c) {
  bool window_ = KIND == 5 || KIND == 4;
  vec2 q = bodyAt(p);
  float s = bodyScale(), d = logoFlat(q) * s;
  c *= 1. - uBodyLook.w * smoothstep(-.004, .01, d) * (1. - .25 * exp(-max(d, 0.) * 3.));
  float full = uBodyLook.y, lit = bodyLit, px = 1.5 / res.y;
  vec3 paint = logoPaint(q), line = screenly(mix(uInk[1], BONE, .45) * 1.6);
  float top = q.y / logoHalf.y + .05 * sin(q.x * 5. + time * 7.) * (1. - full) - (full * 2.3 - 1.15);
  float in_ = smoothstep(.02, -.02, top);
  // Dark air close to it, so that it reads on any picture.
  if (!window_) c *= 1. - .8 * lit * smoothstep(.09, 0., abs(d));
  if (full > 0.) {
    vec4 solid = logo(turn(uBody.w) * (p - bodySpot), turnY(uBodyLook.x), s, BRAND);
    c = mix(c, screenly(solid.rgb * 1.5), solid.a * in_ * lit);
    c += line * smoothstep(.05, 0., abs(top)) * step(full, .99) * step(.01, full) * smoothstep(.004, -.004, d) * lit;
  }
  // A window is what is left when the logo has drained.
  if (window_) return c;
  c = mix(c, screenly(paint * 2.), ownDetail(q) * .8 * lit * (1. - in_));
  return c + line * smoothstep(.008 + px, .003, abs(d)) * (.75 + .5 * kick) * lit * mix(1., .35, in_) + screenly(paint * 2.) * .3 * exp(-max(d, 0.) * 14.) * step(0., d) * lit * (.4 + kick);
}
// The next track's colour gets into the lights and the edges of this picture.
vec3 seep(vec2 uv, vec3 c) {
  vec3 mine = screenly(tintNext(uv.x * .5 + .25 * uv.y) * 2.5);
  float l = luma(c), rim = smoothstep(.25, .75, length(uv - .5));
  c = mix(c, mine * (.15 + 1.1 * l), SEEP * .75 * smoothstep(.15, .7, l));
  return c + mine * rim * SEEP * (.14 + .4 * kick);
}

vec3 both(vec2 uv, vec2 p) {
  if (KIND == 1) return melt(uv, p);
  if (KIND == 2) return tear(uv, p);
  if (KIND == 3) return dissolve(uv, p);
  if (KIND == 4) return wipe(uv, p);
  if (KIND == 5) return grow(uv, p);
  if (KIND == 6) return through(uv, p);
  if (KIND == 7) return pour(uv, p);
  if (KIND == 8) return shatter(uv, p);
  if (KIND == 9) return mosh(uv, p);
  if (KIND == 10 && FLEW < 0.) return old(uv);
  return new(uv);
}
// A double: a half from each side, lit in its own track's colour. They squeeze
// what is left between them and slam together on the hit.
#define CLOSE uPair.z
float halfWide() { return res.x / res.y + LEAN + .1; }
float halfGap() { return halfWide() * (1. - pow(CLOSE, .8)) * (1. + .12 * kick * CLOSE) + .05 * kick * step(CLOSE, .97); }
vec3 halves(vec2 uv, vec2 p) {
  float wide = halfWide(), gap = halfGap(), u = p.x - LEAN * p.y, side = u < 0. ? -1. : 1., d = abs(u) - gap;
  vec3 mine = sideLight(side, p.y * .12);
  if (d > 0.) {
    // Each half carries its part of the new picture in with it.
    vec3 c = new(toUv(p - vec2(side * gap, 0)));
    // Called off on the way, the colour lets go again.
    float lit = KIND == 10 ? smoothstep(1., .85, T) : 1.;
    float ribs = smoothstep(.34, .1, abs(fract(d * 4. - beat * .5) - .5)) * exp(-d * .9);
    vec3 on_ = mine * (.16 + 1.1 * luma(c) + .22 * ribs * (1. + 1.5 * kick) + exp(-d * 12.) * (.55 + .5 * kick));
    return mix(c, mix(on_, vec3(1), smoothstep(.8, 1., luma(c)) * .5) + vec3(1) * smoothstep(.014, .003, d), lit);
  }
  // What is between them is pressed thin, and bulges. Pictures made of the
  // last one must stay where they are.
  if (KIND != 3 && KIND != 9) {
    float x = u / gap, thin = mix(1., .55, CLOSE * CLOSE);
    p = vec2(x * mix(wide, (wide - LEAN - .3) * thin, smoothstep(0., .25, CLOSE)) + LEAN * p.y, p.y * (1. - .15 * CLOSE * (1. - x * x)));
  }
  return both(toUv(p), p) * (1. - .35 * CLOSE) + mine * exp(d * 14.) * .7 * (.5 + kick);
}
// What goes on top of a double once it is lit: the seam, which is the sound
// itself. The bass pushes it about.
vec3 seam(vec2 p, vec3 c) {
  float u = seamAt(p), px = 1.5 / res.y, line = smoothstep(.007 + px, .002, abs(u));
  vec3 mine = sideLight(u, p.y * .12), white = mix(mine, vec3(1), .6);
  if (TRAILS) return max(c, white * line * .8 * uPair.x);
  return c + uPair.x * (white * line + mine * exp(-abs(u) * 11.) * (.18 + .4 * kick + .5 * exp(-dropAge * .45)));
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
  c = mix(c, sum / 6., f);
  float kind = mod(DROP, 3.);
  // In the new track's colour when it lands in its own scene, else in one of
  // the worn logo's colours, the next one each time.
  vec3 hue = MINE > .5 ? tintNow(uv.x) : brand(DROP * .25);
  // A grey one would only look like fog: take the logo's first colour.
  if (min(hue.r, min(hue.g, hue.b)) > .45 * max(hue.r, max(hue.g, hue.b))) hue = uInk[0];
  hue = screenly(hue / max(hue.r, max(hue.g, hue.b)));
  // A scene that was opening is already the news: brightest at the rim, where
  // the old picture flies out, so the change stays in sight.
  if (KIND > 0) f *= mix(.45, 1., smoothstep(.3, 1.7, length(p)));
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
  vec2 p = (vUv * 2. - 1.) * vec2(res.x / res.y, 1.) * (1. + PULL), uv = toUv(p);
  vec3 c = FORCE > 0. ? broken(uv, p) : CLOSE > 0. ? halves(uv, p) : both(uv, p);
  // Pictures made of the last one would take the colour again every time.
  if (SEEP > 0. && KIND != 9 && KIND != 3) c = seep(uv, c);
  c *= 1. - DARK * (1. - .6 * CLOSE);
  if (LAND >= 0.) c = land(uv, p, c);
  if (uPair.x > 0.) c = seam(p, TRAILS ? c : doubled(p, c));
  if (bodyLit > .002) c = wear(p, c);
  // Turned down, the picture changes more slowly and never as far.
  if (SOFT < .999) c = mix(prev(vUv), c, 1. - pow(1. - mix(.1, 1., SOFT * SOFT), max(STEPS, .5)));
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
  readonly runs = new Map<string, Run>();
  private scenes: Record<string, Scene>;
  private adapt: boolean;
  readonly w: number;
  readonly h: number;
  private pair?: [Buffer, Buffer];
  private age = -1;
  private last = NaN;
  private own?: boolean;
  private shown?: Buffer;
  private meter = new Meter();
  readonly body = new Body();
  private drops = -1;
  /** Which picture the ends of a change are at, eased. */
  private ends?: { of: string; at: number[] };
  /** The last of the old scene, on a machine that cannot draw two. It melts
   * from there, or where it was already opening it stands in as it was. */
  private still?: { of: string; from: number; melts: boolean; picture: Buffer };
  /** The change that is on, and what this machine can afford of it. Said once,
   * so that an opening never goes back. */
  private afford?: { of: string; both: boolean; since: number };
  private far = 0;
  private rate = 0.1;
  private beat = NaN;
  private dark = 0;
  private hushed = 0;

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

  /** Keeps the logo on its way through a picture that is not drawn. */
  listen(t: number, { signal }: Feed, plan: Plan) {
    // It changes for the other one out of sight, or in the light of a drop.
    const hit = this.drops >= 0 && signal.drops > this.drops;
    this.drops = signal.drops;
    if (this.own === undefined || hit || (this.body.hidden && !plan.from))
      this.own = wearsOwn(signal);
    // It stays hidden, and nothing is drawn over the scenes.
    if (!TRAVELS) return;
    const place = (id?: string) =>
      id ? this.scenes[id]?.place?.(signal) : undefined;
    this.body.step(
      ...([t, signal, plan, roomOf(this.w / this.h, this.own)] as const),
      ...([
        place(plan.scene),
        place(plan.from),
        this.ends?.at.slice(3),
      ] as const),
    );
  }
  /** The round things in the two pictures. The eye follows, it never jumps. */
  private aim(plan: Plan, ms: number) {
    const aspect = this.w / this.h;
    const of = (id: string) => {
      const own = this.runs.get(id)?.own;
      const [x, y, r] = (own && this.scenes[id].focus?.(own, aspect)) ?? [
        ...(this.scenes[id].place && !this.body.hidden
          ? this.body.look
          : [0, 0]),
        0.25,
      ];
      return [x, y, r];
    };
    const at = [...of(plan.from!), ...of(plan.scene)],
      name = plan.from + ">" + plan.scene;
    if (this.ends?.of !== name || at.some((v) => !Number.isFinite(v)))
      this.ends = { of: name, at: at.map((v) => (Number.isFinite(v) ? v : 0)) };
    else
      this.ends.at.forEach(
        (v, i, all) => (all[i] = v + (at[i] - v) * (1 - Math.exp(-ms / 220))),
      );
    return this.ends.at;
  }

  /** Draws the picture for time t (ms). Returns false if the GPU is away. */
  render(t: number, feed: Feed, plan: Plan): boolean {
    if (this.last === t) return !!this.shown;
    const steps = Number.isFinite(this.last)
      ? Math.min(3, ((t - this.last) * 60) / 1000)
      : 1;
    const ms = Number.isFinite(this.last) ? Math.min(100, t - this.last) : 0;
    this.last = t;
    this.shown = undefined;
    const c = context();
    if (!c || c.gl.isContextLost()) return false;
    const { gl } = c;
    if (this.age !== contextAge()) this.pair = this.still = undefined;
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
    this.listen(t, feed, plan);
    feed = {
      ...{ ...feed, own: this.own },
      // Without it, a scene about the logo has it still in the middle.
      body: TRAVELS ? this.body.look : undefined,
      close: plan.close,
    };
    // A track without colours of its own takes those of the logo.
    wearTints(inkOf(this.own));
    const draw = (id: string) => {
      const run = this.made(id);
      return run.render(t, feed) ? run : undefined;
    };
    const was = plan.from ? this.runs.get(plan.from) : undefined;
    // A machine that already struggles does not draw two scenes at once. In a
    // wind-up it keeps the old one. Then the last of it melts off the new one.
    const slow = () =>
      this.adapt &&
      !!was?.picture &&
      (was.scale < 0.6 || (this.runs.get(plan.scene)?.scale ?? 1) < 0.6);
    const change = plan.from && plan.from + ">" + plan.scene;
    if (!change) this.afford = undefined;
    else if (this.afford?.of !== change)
      this.afford = { of: change, both: !slow(), since: t };
    const afford = this.afford;
    if (afford && !afford.both && plan.opens)
      plan = {
        ...{ ...plan, scene: plan.from!, from: undefined },
        ...{ kind: 0, mix: 1, close: 0 },
      };
    else if (afford && was?.picture && this.still?.of !== plan.from) {
      // It turned out too much halfway: the old one stands still from here on,
      // before the page has to make everything coarser.
      const over = this.adapt && t - afford.since > 500 && strained(t) > 500;
      if (!afford.both || over || slow())
        this.keep(gl, plan, was, !afford.both);
    }
    if (!plan.from) this.keep(gl);
    const still = this.still;
    // The eye is still on the old one while the new one winds up.
    if (was) was.leaving = !plan.opens && was !== this.runs.get(plan.scene);
    const now = this.runs.get(plan.scene);
    if (now) now.leaving = false;
    if (was?.picture && plan.from) this.made(plan.scene).steep(was.picture);
    const run = draw(plan.scene);
    const from = plan.from && !still ? draw(plan.from) : undefined;
    for (const [id, idle] of this.runs)
      if (id !== plan.scene && !(from && id === plan.from)) idle.rest();
    if (!run?.picture) return false;
    const old = still?.picture ?? from?.picture;
    if (still?.melts)
      plan = {
        ...{ ...plan, kind: MELT },
        mix: Math.max(0, (plan.mix - still.from) / (1 - still.from)),
      };
    // A drop we can see coming: everything pulls in and sinks a little, and the
    // hit throws it out and lights the whole frame. No scene can miss it.
    const { due, dropAge, drops, on, share, punch, hush, beat, pair } =
      feed.signal;
    const close = due < 0.6 && due > -0.15 ? 1 - Math.max(0, due) / 0.6 : 0;
    const pull =
      soft *
      punch *
      (0.1 * close * close * (3 - 2 * close) -
        (dropAge < 2 && on > 0.5 ? 0.12 * Math.exp(-dropAge * 4) : 0));
    // With every fader down it goes dark, but only the logo's outline stays.
    this.hushed = hush ? this.hushed + ms : 0;
    const sink =
      this.hushed > 90
        ? 0.8
        : due < 1 && due > -0.15
          ? 0.8 * punch * (1 - Math.max(0, due)) ** 2
          : 0;
    this.dark =
      dropAge < 0.2
        ? 0
        : this.dark + (sink - this.dark) * (1 - Math.exp(-ms / 35));
    const dark = this.dark < 0.004 ? 0 : this.dark,
      land = dropAge < 1.2 && on > 0.5 ? dropAge : -1;
    // How fast the change goes, in parts of it a beat.
    const passed = beat - this.beat;
    if (old && passed > 0 && plan.mix > this.far)
      this.rate +=
        ((plan.mix - this.far) / passed - this.rate) * Math.min(1, passed * 2);
    if (!old) this.rate = 0.12;
    this.far = old ? plan.mix : 0;
    this.beat = beat;
    const mixing =
      !!old ||
      plan.force > 0 ||
      !this.body.hidden ||
      soft < 1 ||
      share > 0 ||
      pair > 0 ||
      plan.close > 0 ||
      dark > 0 ||
      Math.abs(pull) > 0.0005 ||
      land >= 0;
    this.gpuMs =
      run.gpuMs + (from?.gpuMs ?? 0) + (mixing ? this.meter.ms || 0 : 0);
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
      const first = old ?? run.picture;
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
      ...[old ? plan.kind : 0, plan.mix, plan.glitch, plan.force],
      ...[plan.seed % 977, plan.flew, soft, steps],
      ...[dark, land, (0.3 + 0.7 * soft) * punch, drops % 600],
      ...[Math.min(1, share * 1.6), +plan.tinted, pull],
      this.rate,
    ].forEach((v, i) => (own[i] = v));
    gl.disable(gl.BLEND);
    const timed = this.meter.begin(gl, t);
    pass(gl, p, this.pair[1]);
    listenIn(gl, p, this.pair[1], feed, own);
    sample(gl, p, "uPrev", 0, this.pair[0].tex);
    if (old) gl.uniform3fv(p.at("uFocus"), this.aim(plan, ms));
    sample(gl, p, "uSim", 1, (old ?? run.picture).tex);
    sample(gl, p, "uBloom", 2, run.picture.tex);
    triangle(gl);
    if (timed) this.meter.end(gl);
    this.pair.reverse();
    this.shown = this.pair[0];
    return true;
  }

  private made(id: string) {
    let run = this.runs.get(id);
    if (!run) {
      run = new Run(this.scenes[id], this.w, this.h, this.adapt);
      this.runs.set(id, run);
    }
    return run;
  }
  /** Holds on to the last picture of a scene, or lets go of it. */
  private keep(
    gl: WebGL2RenderingContext,
    plan?: Plan,
    run?: Run,
    melts = false,
  ) {
    if (this.still) drop(gl, this.still.picture);
    this.still = undefined;
    const from = run?.picture;
    if (!plan || !from) return;
    const picture = buffer(gl, from.w, from.h, { half: false, wrap: true });
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, from.fbo);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, picture.fbo);
    gl.blitFramebuffer(
      ...([0, 0, from.w, from.h, 0, 0, from.w, from.h] as const),
      ...([gl.COLOR_BUFFER_BIT, gl.NEAREST] as const),
    );
    this.still = {
      ...{ of: plan.from!, from: Math.min(0.9, plan.mix) },
      ...{ melts, picture },
    };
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
    if (gl && this.age === contextAge()) {
      this.free(gl);
      this.keep(gl);
    }
    this.meter.clear(gl);
    this.pair = this.shown = this.still = undefined;
  }
}
