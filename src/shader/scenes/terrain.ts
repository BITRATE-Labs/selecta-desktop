// The edge of now: land is made by the music on the skyline and rushes at you
// over a black mirror sea, towards an eclipse. The logo only stands in it for
// the first bars of a drop and the last bar of a phrase.
// The skyline is the sound this instant; the shore beside you is what played a
// second ago. Kick rears a wall of burning rock and rolls it to the horizon,
// snare is lightning and a fault that throws the land sideways, bass heaves
// the camera and heats the sea, mids are the aurora, hats walk needles down
// the shores. A breakdown is still water under a low cold sun. The sun
// collapses just before the drop, then fills the sky as the mountains go up.
// Phrases take turns: open sea, canyon, small planet. The camera never sits:
// every four bars it skims the water, dives at the disc until its grooves fill
// the frame, banks along a wall or looks straight down.
import type { Scene } from "../scene";

const LONG = 32; // how much land is kept, front to back
const WIDTH = 512, // the land in texels
  ROWS = 768;
const AHEAD = 17; // from the camera to the skyline
const HOME = 0,
  SKIM = 1,
  DISC = 2,
  BANK = 3,
  DOWN = 4;
// Four shots of four bars, one row per 16 bars.
const shots = [
  [SKIM, BANK, DOWN, DISC],
  [BANK, DISC, SKIM, DOWN],
  [DOWN, SKIM, DISC, BANK],
];

export default {
  name: "Edge of now",
  simSize: [WIDTH, ROWS],
  common: `
    const float LONG = ${LONG}., WIDE = 14.;
    #define camZ own[0]
    #define curl_ own[1]
    #define barrel own[2]
    #define camY own[3]
    #define roll own[4]
    #define lens own[5]
    #define look own[6]
    #define wet own[7]
    #define yaw own[11]
    #define walls own[12]
    #define tower own[13]
    #define sunR own[14]
    #define pitch own[15]
    #define edgeZ (own[0] + ${AHEAD}.)
    // Colour by heat, and the second colour set against it.
    vec3 hot(float t) {
      t = max(t, 0.);
      vec3 a = vec3(1.7 * t, .34 * t * t, .02 * t * t * t);         // ember
      vec3 b = vec3(.32 * t * t, 1.2 * t, .05 * t + .12 * t * t);   // toxic
      vec3 c = vec3(.75 * t * t, .03 * t + .1 * t * t, 1.8 * t);    // ultraviolet
      vec3 d = vec3(.12 * t + .5 * t * t * t, .5 * t * t + .1 * t, 1.1 * t); // cold
      vec3 k = look < .5 ? a : look < 1.5 ? b : c;
      return mix(k, d, calm * .85);
    }
    vec3 other() {
      vec3 k = look < .5 ? vec3(0, .62, 1.) : look < 1.5 ? vec3(1., .02, .55) : vec3(1., .3, .01);
      return mix(k, vec3(.2, .5, .65), calm);
    }
    // Which band stands at x: bass in the middle, highs at the rims.
    float band(float x) { return .04 + .9 * pow(min(abs(x) / WIDE, 1.), .75); }
    // One wall per kick, tallest in the middle distance and later in the bar.
    float wall(int i, float r) {
      float at = own[8 + i], d = r - at;
      return smoothstep(.5, 5., at) * max(1. - at / 20., 0.) * exp(-d * d * (d > 0. ? 3. : .9)) * (1. + .7 * bar) * (1. + .5 * drop);
    }
    // How far through a build, up to the drop. build alone fades with calm.
    float rise() { return calm > .5 ? min(build / calm, 1.) : 0.; }
    // Needles stand along both shores, one slot each 1.3 of land.
    float needle(vec2 g) {
      float slot = floor(g.y / 1.3);
      return exp(-3.4 * length(vec2(abs(g.x) - 3.6 - 1.6 * rand(slot), g.y - (slot + .5) * 1.3)));
    }
    vec2 landUv(vec2 g) { return vec2(g.x / WIDE * .5 + .5, fract(g.y / LONG)); }
    float land(vec2 g) { return simAt(landUv(g)).r; }
    // The same through a cubic filter, so contours run smooth over texels.
    float landSoft(vec2 g) {
      const vec2 size = vec2(${WIDTH}., ${ROWS}.);
      vec2 at = landUv(g) * size - .5, i = floor(at), f = at - i;
      vec2 a = 1. - f, w0 = a * a * a / 6., w3 = f * f * f / 6.;
      vec2 w1 = (4. - 6. * f * f + 3. * f * f * f) / 6., lo = w0 + w1, hi = 1. - lo;
      vec2 A = (i - .5 + w1 / lo) / size, B = (i + 1.5 + w3 / hi) / size;
      return lo.y * (lo.x * simAt(A).r + hi.x * simAt(vec2(B.x, A.y)).r) +
             hi.y * (lo.x * simAt(vec2(A.x, B.y)).r + hi.x * simAt(B).r);
    }`,
  sim: `
    float ridged(vec2 g) {
      float sum = 0., a = .55, last = 1.;
      for (int i = 0; i < 5; i++) {
        float n = 1. - abs(snoise(g));
        n *= n; sum += a * n * last; last = n;
        g = turn(.9) * g * 2.1 + 7.; a *= .5;
      }
      return sum;
    }
    // r: height now. g: height it was born with. b: rock. a: heat at birth.
    vec4 sim(vec2 uv, vec2 p) {
      float x = (uv.x * 2. - 1.) * WIDE;
      float old = mod(edgeZ - uv.y * LONG, LONG), z = edgeZ - old;
      vec4 s = simAt(uv);
      float b = band(x), side = smoothstep(1.8, 5.8, abs(x));
      if (old < .7 || s.b == 0.) {
        float rock = ridged(vec2(x * .2 + 3., z * .24));
        float level = s.b == 0. ? .5 : spec(b) * .75 + .25 * spec(b + .03);
        s.g = level * mix(.25, 3.4, side) * (.25 + 1.3 * rock);
        s.b = rock + .001;
        s.a = level * level;
      }
      float h = (s.g * .85 + s.b * mix(.2, 1.7, side) * (.4 + .8 * specSlow(b))) * mix(1., walls, side);
      // Every rock jumps with its own band, most of all at the skyline.
      h += s.b * spec(b) * mix(.3, 1.6, side) * (1. + 1.2 * exp(-old * .5));
      float r = length(vec2(x * .6, z - camZ));
      for (int i = 0; i < 3; i++) h += 2.4 * wall(i, r) * (.35 + s.b);
      // Each hat throws up the next needle along the shores.
      h += (1. - calm) * (1. - 5. * barrel) * needle(vec2(x, z)) * (.3 + 3.8 * pow(.72, mod(hats - floor(z / 1.3), 9.)) * (.4 + highSlow));
      // Never through the lens.
      float near = smoothstep(4.5, 1.5, z - camZ) * smoothstep(3.5, 1.5, abs(x));
      s.r = mix(h, min(h, wet - .4), near);
      return s;
    }`,
  warp: `
    vec3 warp(vec2 uv, vec2 p) {
      vec2 a = toUv(p * (.985 - .03 * kick)), b = toUv(p * (.97 - .05 * kick - .03 * snare));
      return max(vec3(prev(b).r, prev(a).g, prev(a).b) * .94 - .002, 0.);
    }`,
  draw: `
    float strike; // lightning now
    float fault;  // how far the land is torn
    vec2 foot;    // where the lightning lands, on the picture
    // Into the bent world: x along the ground, y above it, z ahead.
    vec3 bend(vec3 q) {
      float k = curl_ + barrel * smoothstep(11., 2., q.z);
      if (abs(k) > .002) {
        float R = 1. / k;
        vec2 d = vec2(q.x, R - q.y) * sign(R);
        q.x = atan(d.x, d.y) * abs(R);
        q.y = R - length(d) * sign(R);
      }
      return q;
    }
    // Where that spot is on the land, once the fault has thrown it aside.
    vec2 ground(vec3 q) {
      if (fault <= 0.) return vec2(q.x, camZ + q.z);
      float slab = floor((camZ + q.z) / 2.6), far = max((slab + .5) * 2.6 - camZ, 0.);
      float way = mod(slab, 2.) * 2. - 1.;
      return vec2(q.x + fault * way * min(.5 * far, 3.2) * (.5 + .5 * rand(vec2(slab, snares))), camZ + q.z);
    }
    // Cracks between plates of rock, 1 in the crack.
    float crack(vec2 g) {
      vec2 at = floor(g), f = g - at;
      float a = 9., b = 9.;
      for (int j = -1; j < 2; j++) for (int i = -1; i < 2; i++) {
        vec2 o = vec2(i, j);
        float d = length(o + rand2(at + o) * .9 - f);
        if (d < a) { b = a; a = d; } else b = min(b, d);
      }
      return exp(-(b - a) * 13.);
    }
    float zig(float y, float seed) {
      float w = 0., a = .11;
      for (int i = 0; i < 4; i++) { w += a * snoise(vec2(y * 2.3 * exp2(float(i)), seed + float(i) * 9.)); a *= .52; }
      return w;
    }
    // Lightning with branches, a new tree every time.
    float bolt(vec2 s) {
      float seed = snares * 3.7, tall = 1.15 - foot.y, y = (s.y - foot.y) / tall;
      if (y < 0.) return 0.;
      float lean = (rand(vec2(snares, 4)) - .5) * 1.3;
      float x = s.x - foot.x - lean * y - zig(y, seed) * smoothstep(0., .1, y);
      float c = glow(x, .012 + .012 * y);
      for (int i = 0; i < 6; i++) {
        float f = float(i), from = .22 + .14 * f + .1 * rand(vec2(snares, f)), d = from - y;
        float way = (mod(f + snares, 2.) * 2. - 1.) * (.9 + 1.6 * rand(vec2(f, snares)));
        if (d > 0.) c += .8 * glow(x - way * d - 1.3 * (zig(y * 1.6, seed + f * 5.) - zig(from * 1.6, seed + f * 5.)), .008) * smoothstep(.42, .1, d);
      }
      return c;
    }
    vec3 sky(vec3 rd) {
      float side = atan(rd.x, max(rd.z, .01));
      vec2 q = rd.xy / max(rd.z, .3), o = q - vec2(0, sunR * mix(.35, .12, calm));
      float r = length(o), a = atan(abs(o.x), o.y) / PI, R = sunR * (1. + .05 * bass + .05 * kick);
      float ray = spec(.03 + a * .85), out_ = max(r - R, 0.) / (.35 + .65 * R);
      // Black sun with the spectrum burning round it.
      float comb = .55 + .45 * snoise(vec2(a * 26., time * .4 + floor(kicks) * 3.));
      vec3 c = hot(1.1 * exp(-out_ * 2.2)) * (.1 + .16 * energy + .2 * kick);
      c += hot(.4 + .8 * ray) * exp(-out_ * mix(8., 1.6, ray)) * ray * comb * (.45 + .8 * kick);
      c += hot(1.) * (glow(r - R, .008 + .01 * kick) * 1.4 + .6 * exp(-out_ * 16.)) * (.6 + .8 * kick);
      // Aurora on the mids.
      float n = fbm(vec2(side * 1.6 + midTime * .14, q.y * .22 - midTime * .05));
      float curtain = pow(max(1. - abs(n) * 2., 0.), 4.) * smoothstep(.1, .8, q.y + .35 * abs(q.x));
      c += other() * curtain * (.12 + .8 * mid) * (.65 + .35 * snoise(vec2(side * 9. + n * 6., highTime * .7)));
      c += other() * .035 * smoothstep(0., 1.6, abs(q.x)) * (.5 + energy);
      // Hats sizzle along the skyline, each in its own places.
      float hiss = spec(.55 + .4 * rand(vec2(floor(side * 60.), hats)));
      c += (other() + .15) * hat * hiss * hiss * exp(-q.y * mix(26., 5., hiss)) * 1.8 * (1. - calm);
      // Clouds that the lightning lights from inside.
      c += vec3(.6, .75, 1.) * strike * .7 * exp(-length(q * lens - foot - vec2(0, .5)) * 1.3) * (.5 + n);
      c *= smoothstep(R - .01, R + .01, r);
      // The disc is a record: its grooves are the last seconds of sound.
      float turn_ = fract(1. - r / R), groove = past(.04 + .9 * a, turn_ * .9);
      c += mix(hot(.7), other(), turn_) * groove * groove * (.35 + .65 * step(.35, fract(turn_ * 34.))) * (.05 + .06 * calm + .1 * kick) * (1. + 3. * smoothstep(1.2, 2.2, R)) * smoothstep(R, R - .03, r);
      vec2 cell = floor(q * 16.);
      c += vec3(2.) * step(.97, rand(cell)) * smoothstep(.2, 0., length(fract(q * 16.) - .5)) * (.15 + hat) * step(R, r);
      return c;
    }
    // Everything beyond the land, by direction: the sky and the tower in it.
    vec3 beyond(vec3 rd) {
      vec3 c = sky(rd);
      if (rd.z < .2) return c;
      if (tower < .03) return c;
      vec2 at = rd.xy / rd.z * lens;
      float size = mix(.26, .385, tower) * (1. + .1 * drop + .05 * kick) * (1. - .2 * calm);
      vec4 mark = logo(at - vec2(0, size * (1.72 * tower - .95)), turnY(sin(beat * PI / 16.) * .45), size, calm > .5 ? GLASS : CHROME);
      c += hot(1.) * exp(-logoNear * 14.) * (.06 + .4 * kick) * (1. - mark.a);
      return mix(c, mark.rgb * (.42 + .2 * kick) + vec3(.7, .85, 1.) * strike * .5, mark.a);
    }
    vec4 draw(vec2 uv, vec2 p) {
      strike = snare * snare * (.75 + .25 * sin(snareAge * 190.));
      fault = (1. - calm) * (1. - smoothstep(.075, .3, snareAge)) * step(.5, snares);
      bool crown = mod(snares, 3.) == 1.;
      foot = crown ? vec2(0, .62) : vec2((fract(snares * .618) - .5) * 2.8, .12 + .15 * rand(vec2(snares, 8)));
      vec2 s = turn(roll) * p - vec2(0, pitch);
      vec3 rd = turnY(yaw) * normalize(vec3(s, lens)), ro = vec3(0, camY, 0);
      float t = .3, h = 0., before = t;
      bool hit = false;
      vec3 q;
      for (int i = 0; i < 76; i++) {
        q = bend(ro + rd * t);
        if (q.z > ${AHEAD}. || q.z < -2. || abs(q.x) > WIDE || t > 28.) break;
        float gap = q.y - max(land(ground(q)), wet);
        if (gap < .003 * t) { hit = true; break; }
        before = t;
        t += clamp(gap * .5, .014 * (1. + t * .6), 1.5);
      }
      vec3 c;
      vec3 mist = mix(hot(.55) * exp(-abs(rd.x) * 1.4), other() * .16, .25 + .3 * calm) * (.05 + .1 * energy + .16 * kick);
      vec3 bolts = vec3(.8, .92, 1.2);
      if (hit) {
        for (int i = 0; i < 5; i++) {
          float m = .5 * (before + t);
          q = bend(ro + rd * m);
          if (q.y < max(land(ground(q)), wet)) t = m; else before = m;
        }
        q = bend(ro + rd * t);
        vec2 g = ground(q);
        h = landSoft(g);
        float r = length(vec2(g.x * .6, q.z)), front = 0.;
        for (int i = 0; i < 3; i++) front += wall(i, r);
        float seam = abs(fract((camZ + q.z) / 2.6 + .5) - .5) * 2.6;
        seam = abs(seam + .16 * snoise(vec2(g.x * 1.3, snares)));
        seam = fault * exp(-seam * 34. / (1. + .3 * t)) * (.4 + .6 * rand(floor(g.x * 5.)));
        vec3 spot = vec3(foot.x * 9. / lens, 3.5, 9.) - vec3(q.x, q.y, q.z);
        float lit = strike * 30. / (5. + dot(spot, spot));
        if (q.y > wet + .012 * (1. + .3 * t)) {
          float e = .05 + .006 * t;
          vec2 dh = vec2(land(g + vec2(e, 0)) - land(g - vec2(e, 0)), land(g + vec2(0, e)) - land(g - vec2(0, e))) / (2. * e);
          vec3 w = vec3(g.x, q.y, g.y);
          float grit = snoise(w * vec3(2.2, 3.4, 2.2)), fine = snoise(w * 6.5) * smoothstep(12., 3., t);
          vec3 n = normalize(vec3(-dh.x + .35 * grit + .25 * fine, 1, -dh.y + .35 * fine - .2 * grit));
          float facing = max(dot(normalize(vec3(-dh.x, 1, -dh.y)), -rd), .05), b = band(g.x), now = spec(b);
          // The eclipse lights the land from behind, with short shadows.
          vec3 to = vec3(0, 3.5, 19) - q;
          to /= length(to);
          float shade = 1.;
          for (int i = 1; i < 5 && dot(n, to) > 0.; i++) {
            vec3 a = q + to * float(i) * .45;
            shade = min(shade, 1. - 2.2 * (land(ground(a)) - a.y));
          }
          float sun = max(dot(n, to), 0.) * clamp(shade, 0., 1.);
          // Layered rock: dark beds between lit ones.
          float bed = .5 + .5 * sin(q.y * 9. + grit * 2.2 + g.y * .6);
          float tint = clamp(.55 + .5 * grit + .3 * fine, .12, 1.3) * mix(1., .35 + bed * bed, smoothstep(16., 5., t));
          vec3 body = hot(.9) * sun * sun * (.35 + .25 * energy + .5 * kick) * tint;
          body += other() * (.008 + .03 * max(n.y, 0.) + .035 * smoothstep(.2, 1., -n.z)) * tint * (.5 + 1.2 * mid);
          body += hot(1.) * pow(1. - facing, 5.) * (.12 + .4 * kick);
          // Seams of fire, alive with the bass and white hot in a kick's wall.
          float vein = t > 16. ? 0. : crack(vec2(w.x + .5 * w.y, w.z + .7 * w.y) * .8 + .12 * grit) * smoothstep(16., 7., t);
          body += hot(.75 + .35 * front) * vein * (.03 + .3 * bass * bass + 1.3 * front);
          body += hot(.6) * front * .12 * tint;
          // A few broad contours, as bright as their own band is loud.
          float steep = length(dh), level = q.y * .95 - midTime * .35;
          float d = abs(fract(level) - .5) / (.95 * steep / sqrt(1. + steep * steep) + .03);
          float wide = t * 5. / res.y / max(facing, .3) / lens + .012;
          float line = wide * wide / (d * d + wide * wide) * min(1., .09 / wide);
          vec3 ink = mix(hot(1.1), other() * 1.2, smoothstep(3.6, 5., abs(g.x) + h * .3));
          body += ink * line * (.05 + .8 * now * now + .1 * drop + .7 * hat * smoothstep(3.6, 5., abs(g.x)));
          // Needles, lit from the tip.
          body += other() * pow(needle(g), 1.5) * smoothstep(.8, 3., h) * (.25 + 1.8 * hat) * tint * (1. - calm);
          body += bolts * lit * (.25 + max(dot(n, normalize(spot)), 0.)) * tint;
          c = body;
        } else {
          // Black mirror sea. The sound itself ripples it.
          float soft = 1. / (1. + t * .25);
          vec2 rip = vec2(snoise(vec2(g.x * 1.1, g.y * .8 + time * .8)), snoise(vec2(g.x * .7 + 9., g.y * 1.7 - time)));
          rip = rip * (.025 + .07 * bassSlow) * (1. - .7 * calm) + vec2(0, wave(clamp(q.x * .06 + .5, 0., 1.)) * .1) * (1. - calm);
          rip += .5 * front * vec2(q.x * .3, 1.);
          vec3 n = normalize(vec3(rip.x * soft, 1, rip.y * soft)), m = reflect(rd, n);
          m.y = max(m.y, .004);
          // The land stands in it too.
          float u = .15, stands = 0., top = 0.;
          for (int i = 0; i < 16; i++) {
            vec3 a = vec3(q.x, wet, q.z) + m * u;
            if (a.z > ${AHEAD}.) break;
            float hh = land(ground(a));
            if (hh > a.y) { stands = 1.; top = a.y; break; }
            u *= 1.36;
          }
          vec3 seen = beyond(normalize(m));
          seen = mix(seen, hot(.5) * (.03 + .12 * kick) + other() * .015 * top, stands);
          float skin = pow(1. - max(dot(n, -rd), 0.), 3.);
          c = seen * (.3 + .6 * skin);
          // Bass heats it from below.
          float swirl = snoise(vec2(g.x * .5 + rip.x * 6., g.y * .35)) * .5 + .5;
          c += hot(.3 + .7 * bass) * bass * bass * swirl * swirl * .16 * (1. - calm);
          c += hot(1.) * front * .3 + bolts * lit * .12;
          // Fire along the waterline.
          float shore = smoothstep(.3, 0., wet - h);
          c += hot(1.) * shore * shore * (.05 + .3 * bass + .5 * kick) * (1. - .7 * calm);
        }
        c += hot(1.2) * seam * .9;
        float haze = 1. - exp(-t * t * .0035 * (1. + .8 * exp(-max(q.y - wet, 0.) * 1.5)));
        c = mix(c, mist, haze);
      } else {
        // Past the skyline the sea runs on, a mirror to the horizon.
        bool under = rd.y < 0.;
        if (under) rd.y = -rd.y;
        c = beyond(normalize(rd)) * (under ? .55 : 1.);
        c = mix(c, mist, .75 * exp(-abs(rd.y) * 22.));
      }
      float light = bolt(s) * strike;
      c += bolts * light * 5.;
      c += bolts * strike * 2. * exp(-length(s - foot) * 9.);
      // Strobe that doubles its rate through the build, then nearly nothing.
      float up = rise(), hush = smoothstep(.89, .93, up);
      c *= 1. + 1.6 * smoothstep(.2, .7, up) * (1. - hush) * step(.5, fract(beat * exp2(floor(up * 4.)) * .5));
      c *= 1. - .8 * hush;
      float keep = (.14 + .3 * strike) * step(1., dropAge);
      return vec4(c * (1. - keep), 1. - keep);
    }`,
  show: `
    vec3 show(vec2 uv, vec2 p) {
      vec2 off = p * .006 * (kick + 1.4 * snare);
      vec3 c = vec3(prev(uv + off).r, prev(uv).g, prev(uv - off).b);
      c += blur(uv) * (.25 + .25 * kick);
      // Deep blacks: haze falls away, light stays.
      float l = max(c.r, max(c.g, c.b));
      c *= (1.5 + .5 * kick) * (1. + .15 * drop) * (1. - .05 * calm) * l / (l + .12);
      // Some snares burn the picture to a negative; more of them after a drop.
      float every = drop > 0. ? 2. : 4.;
      float flip = step(.6, snare) * step(every - 1.5, mod(snares, every)) * (1. - calm);
      c = mix(c, (look < .5 ? vec3(1., .02, .4) : other()) * max(1. - l * 1.6, 0.) * 1.3, flip);
      // The drop: dark, white, dark, then all of it at once.
      c *= 1. - .96 * smoothstep(.945, .95, rise());
      if (drop > 0. && dropAge < .16) c = vec3(dropAge < .12 ? 1.6 : 0.);
      return c;
    }`,
  each: ({ signal: s }, mem) => {
    const dt = Math.min(0.1, Math.max(0, s.time - (mem.time ?? s.time)));
    mem.time = s.time;
    /** Towards a value, `ms` to cover most of the way, at any frame rate. */
    const ease = (key: string, to: number, ms: number) =>
      (mem[key] =
        (mem[key] ?? to) +
        (to - (mem[key] ?? to)) * (1 - Math.exp((-dt * 1000) / ms)));
    const loud = 1 - s.calm;
    mem.z =
      ((mem.z ?? 0) +
        dt *
          (mem.shot === SKIM ? 1.5 : 1) *
          (4.5 + loud * (4 + 6 * s.bass + 5 * s.kick) + 6 * s.drop)) %
      (LONG * 64);

    // What this bar looks like.
    const at = Math.floor(s.beat / 4) % 16;
    const landed = s.dropAge < 32;
    const place = landed ? 0 : s.phraseIndex % 3;
    const wave = loud > 0.5 && !landed && (at === 8 || at === 9);
    const row = shots[s.phraseIndex % 3],
      shot = s.dropAge < 16 ? HOME : row[at >> 2],
      side = (s.phraseIndex + (at >> 2)) % 2 ? 1 : -1,
      into = (s.beat % 16) / 16;
    mem.shot = shot;
    const look = landed ? 0 : [0, 2, 0, 0, 0, 1][s.phraseIndex % 6];

    const wet =
      ease("wet", [0.55, 0.3, 0.7][place] + 0.25 * s.calm, 500) +
      0.1 * s.bassSlow;
    const lift = ease("lift", s.bass * loud, 70);
    if (s.kicks !== mem.kicks) mem["r" + (s.kicks % 3)] = 2;
    if (s.snares !== mem.snares) mem.roll = s.snares % 2 ? 0.13 : -0.13;
    mem.kicks = s.kicks;
    mem.snares = s.snares;
    const fronts = [0, 1, 2].map(
      (i) => (mem["r" + i] = (mem["r" + i] ?? 99) + dt * 24),
    );
    // The sun swells through a build, collapses, and bursts open on the drop.
    const rise = s.calm > 0.5 ? Math.min(1, s.build / s.calm) : 0,
      hush = rise > 0.9;
    const sun = hush
      ? ease("sun", 0.1, 90)
      : ease(
          "sun",
          s.calm > 0.5
            ? (shot === DISC ? 0.8 + 2 * into : 0.7) + 0.35 * rise
            : (shot === DISC ? 0.9 + 2.2 * into : landed ? 1.05 : 0.88) +
                0.65 * s.drop +
                (place === 2 ? 0.2 : 0),
          s.drop ? 80 : 350,
        );
    return [
      mem.z,
      // The bass bends the horizon, one way and then the other.
      ease("curl", loud * [0, 0.05, -0.05][place], 250) +
        0.09 * lift * (at % 4 < 2 ? 1 : -1),
      ease("barrel", wave ? 0.2 : 0, wave ? 130 : 200),
      ease(
        "y",
        wet + [1.25 + 0.9 * s.calm, 0.32, 1.1, 1.5, 4.6 - 1.6 * into][shot],
        260,
      ) +
        1.1 * lift +
        0.35 * s.kick * loud,
      ease(
        "roll",
        [
          0.03 * Math.sin(s.time * 0.4),
          0.3 * Math.sin((s.beat * Math.PI) / 8),
          0.5 * side * into,
          -0.55 * side,
          side * (into * 1.8 - 0.9),
        ][shot],
        260,
      ),
      ease(
        "lens",
        shot === HOME ? 1.05 - 0.35 * loud + 0.35 * rise : 0.72,
        200,
      ) -
        0.07 * s.kick -
        0.1 * s.drop,
      look,
      wet,
      ...fronts,
      ease(
        "yaw",
        shot === BANK
          ? side * (0.75 - 0.5 * into)
          : shot === SKIM
            ? 0.25 * Math.sin((s.beat * Math.PI) / 16)
            : 0,
        260,
      ),
      ease(
        "walls",
        s.calm > 0.5 ? 0.3 : wave ? 0.5 : [1, 1.9, 0.75][place] + 0.95 * s.drop,
        s.drop ? 90 : 300,
      ),
      ease(
        "tower",
        !hush && (s.dropAge < 16 || (loud > 0.5 && at === 15)) ? 1 : 0,
        s.dropAge < 16 ? 60 : 200,
      ),
      sun,
      ease("pitch", [-0.08, -0.05, -0.5 * into, 0.1, 0.95][shot], 260) +
        0.2 * lift,
    ];
  },
} satisfies Scene;
