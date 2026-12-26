// Orrery: an engraved chart of four bodies in the logo's four colours. Their
// years are 1, 2, 4 and 16 beats, as the moons of Jupiter keep time, and every
// eighth of a beat a line is ruled from each to the next, so the rosettes are
// drawn by the rhythm itself. Thin lines, black, and rest.
// Kick: the inner body swings past the star and sends out a ring. Snare: a
// transit, and the light drops a notch. Hats: the belt ticks on, with real gaps
// in it. Behind it all the logo is a constellation, joined by one more line on
// each snare. A breakdown tips the system edge-on to a single line, and above it
// stand the last beats, one line each. The build halves the years. On the drop
// all of it stands in line as the logo for a moment, and is flung out.
import type { Scene } from "../scene";

export default {
  name: "Orrery",
  simSize: [2, 1],
  common: `
    #define body(i) vec2(own[(i) * 2], own[(i) * 2 + 1])
    #define TIP own[8]
    #define ZOOM own[9]
    #define RULE own[10]
    #define JOINED own[11]
    #define SUN vec2(own[12], own[13])
    #define FLUNG own[14]
    // From the chart to the paper: tipped, and leaning like the logo.
    vec2 lay(vec2 q) { return SUN + turn(-.28 * TIP) * (q * vec2(1, TIP)) * ZOOM; }
    vec2 lift(vec2 p) { return turn(.28 * TIP) * (p - SUN) / vec2(1, max(TIP, .004)) / ZOOM; }
    float bodySize(int i) { return (.017 + .009 * float(i)) * mix(1., ZOOM, .6); }
    float px() { return 1.4 / res.y; }
    float line(float d, float w) { return smoothstep(w + px(), max(w - px(), 0.), abs(d)); }`,
  // Where the chart lay a picture ago, so the ruled lines move with it.
  sim: `
    vec4 sim(vec2 uv, vec2 p) {
      return uv.x < .5 ? vec4(SUN, TIP, ZOOM) : texelFetch(uSim, ivec2(0), 0);
    }`,
  warp: `
    vec3 warp(vec2 uv, vec2 p) {
      // The ruled lines stay for about two bars. A drop throws them outwards.
      vec4 now = vec4(SUN, TIP, ZOOM), was = texelFetch(uSim, ivec2(1, 0), 0);
      if (was.w == 0.) return vec3(0);
      float keep = mix(.985, .96, calm);
      if (FLUNG < .01 && distance(now, was) < 2e-5) return max(texelFetch(uPrev, ivec2(gl_FragCoord.xy), 0).rgb * keep - .0004, 0.);
      vec2 q = lift(p) * (1. - .05 * FLUNG);
      vec2 at = toUv(was.xy + turn(-.28 * was.z) * (q * vec2(1, was.z)) * was.w), in_ = step(abs(at - .5), vec2(.5));
      // Tipping up draws the old lines out: their light thins as they stretch.
      float thin = min(1., was.z / now.z);
      return max(prev(at) * thin * thin * (FLUNG > .01 ? .95 : keep) - .0004, 0.) * in_.x * in_.y;
    }`,
  draw: `
    vec4 draw(vec2 uv, vec2 p) {
      vec3 c = vec3(0);
      if (RULE > .5) for (int i = 0; i < 3; i++) {
        float d = seg(p, lay(body(i)), lay(body(i + 1)));
        c += mix(uInk[i], uInk[i + 1], .5) * line(d, .0009) * (.7 + .7 * kick);
      }
      // Each body leaves its own colour where it was.
      for (int i = 0; i < 4; i++) {
        float d = length(p - lay(body(i)));
        c += uInk[i] * smoothstep(bodySize(i) * .7, .3 * bodySize(i), d) * .3;
      }
      // The moment of conjunction is the logo, whole, in its own colours.
      if (dropAge < 1.) {
        float size = logoFit(1.5, .8);
        vec2 q = p / size;
        float d = logoFlat(q);
        c = mix(c, logoPaint(q) * 1.1, smoothstep(.006, -.006, d));
      }
      return vec4(c, dropAge < 1. ? 1. : 0.);
    }`,
  show: `
    // The chart's own stars, and the logo among them.
    vec3 heavens(vec2 p) {
      vec3 c = vec3(0);
      vec2 g = p * 15., id = floor(g), dice = rand2(id);
      c += BONE * smoothstep(.09, .02, length(fract(g) - .15 - .7 * dice)) * step(.72, rand(id + 9.)) * (.08 + .3 * hat * step(.6, dice.x));
      // Stars sit where the outline bends out of its cell; lines join them.
      vec2 off = vec2(SUN.x > 0. ? -.88 : .88, .34);
      float size = logoFit(.8, .5);
      vec2 q = (turn(-.0) * (p - off)) / size;
      float d = logoFlat(q);
      if (d < .3) {
        float a = atan(q.y / logoHalf.y, q.x / logoHalf.x) / TAU + .5, part = floor(a * 16.);
        float lit = step(mod(part * 7., 16.), JOINED - .5), fresh = step(abs(mod(part * 7., 16.) - JOINED + 1.), .5) * snare;
        c += BONE * line(d * size, .0011) * lit * (.4 + 1.6 * fresh);
        float n = 5.;
        vec2 cell = (floor(q * n) + .5) / n, e = vec2(.01, 0);
        float at = logoFlat(cell);
        vec2 out_ = vec2(logoFlat(cell + e.xy) - at, logoFlat(cell + e.yx) - at) / e.x;
        vec2 star = cell - out_ * at;
        if (abs(at) < .7 / n && max(abs(star.x - cell.x), abs(star.y - cell.y)) < .5 / n) c += mix(BONE, logoPaint(star - out_ * .02), .5) * smoothstep(.011, .004, length(q - star) * size) * (.5 + 1.5 * fresh + .6 * hat * step(.7, rand(cell * 31.)));
      }
      return c;
    }
    // One line for each of the last beats, as a pulsar is plotted.
    vec3 pulses(vec2 p) {
      vec2 q = p - vec2(SUN.x * -.3, 0);
      float roll = phase, from = SUN.y + .1;
      for (int i = 0; i < 18; i++) {
        float n = float(i) + 1. - roll, y = from + n * .062;
        float bell = exp(-pow(q.x / .62, 2.) * 1.4), ago = clamp((n + roll) / 18., 0., .97);
        float heard_ = past(clamp(.04 + abs(q.x + .05 * sin(n * 3.)) * .85, 0., 1.), ago);
        float d = q.y - y - .42 * bell * heard_ * heard_ - .006 * bell * snoise(vec2(q.x * 16., float(i) - floor(beat)));
        if (abs(q.x) > 1.5) continue;
        if (d < px()) return BONE * smoothstep(px() * 3., px() * .6, abs(d)) * (1.2 - ago * .8) * smoothstep(1.5, .5, abs(q.x));
      }
      return vec3(0);
    }
    vec3 show(vec2 uv, vec2 p) {
      vec3 c = prev(uv), ink = BONE * .3;
      vec2 q = lift(p);
      float r = length(q), a = atan(q.y, q.x);
      // Wide of the line itself, tipping makes lines thicker, so measure on paper.
      float per = max(length(vec2(dFdx(r), dFdy(r))), 1e-5);
      if (dropAge > 1.) {
        // Orbits, with a tick for every beat of the year.
        for (int i = 0; i < 4; i++) {
          float R = own[15] * (i < 1 ? .2 : i < 2 ? .3175 : i < 3 ? .504 : 1.27), years = exp2(float(i < 3 ? i : 4));
          float tick = step(abs(fract(a / TAU * years * 4. + .5) - .5) / (years * 4.) * TAU * R, .0016);
          c += ink * (smoothstep(1.5, .4, abs(r - R) / per) * (.5 + .6 * TIP) + tick * step(abs(r - R), .012 + .012 * step(float(i), 2.)));
        }
        // The belt: grains in lanes, some lanes swept clean.
        float lane = floor(r * 70. / own[15]), w = lane / 70.;
        if (w > .66 && w < 1.06 && TIP > .06) {
          float gap = min(abs(w - .8), min(abs(w - .915), abs(w - .71)));
          float g = (a / TAU + .5) * floor(w * 190.) - hats * (1.2 - w) * .7, no = floor(g);
          float grain = rand(vec2(lane, mod(no, floor(w * 190.))));
          vec2 at = vec2(fract(g) - .5, fract(r * 70. / own[15]) - .5);
          c += BONE * step(.62, grain) * smoothstep(.012, .02, gap) * smoothstep(.32, .1, length(at)) * (.14 + .5 * hat * step(.85, grain));
        }
      }
      // The star: a black disc with a hard rim, and the kick's ring.
      float s = length(p - SUN), big = (.062 + .014 * kick) * ZOOM;
      c *= smoothstep(big - .002, big + .002, s);
      c += BONE * line(s - big, .0022) * (1.2 + 2. * kick) + BONE * .5 * exp(-max(s - big, 0.) * 30.) * (.2 + kick) * step(big, s);
      float run = kickAge * 1.9;
      c += BONE * smoothstep(3.2, .8, abs(r - run) / per) * exp(-kickAge * 3.) * (1. - calm) * 1.6;
      for (int i = 0; i < 4; i++) {
        // Each is a small world, lit from the star's side.
        vec2 o = p - lay(body(i));
        float d = length(o), size = bodySize(i), in_ = smoothstep(size + px(), size - px(), d);
        vec3 n = vec3(o / size, sqrt(max(1. - dot(o, o) / (size * size), 0.)));
        float lit = smoothstep(-.12, .3, dot(n, normalize(vec3(normalize(SUN - lay(body(i))), .25))));
        c = mix(c, uInk[i] * (.1 + 1.5 * lit) + .12 * lit, in_);
        c += uInk[i] * line(d - size * 1.7, .0008) * (.7 + kick);
      }
      c += heavens(p) * (1. - .85 * calm) * smoothstep(2., 1.4, ZOOM) * smoothstep(.5, 4., dropAge) * smoothstep(.0, .012, luma(vec3(.013)) + s * .1);
      if (calm > .02) {
        vec3 rows = pulses(p);
        c = p.y > SUN.y + .06 ? mix(c, rows + c * .15, calm) : c;
        c += BONE * line(p.y - SUN.y, .0008) * calm * (.4 + .6 * bass) * smoothstep(1.78, .2, abs(p.x - SUN.x));
      }
      // A transit: something passes in front, and all of it dims a notch.
      c *= 1. - .42 * smoothstep(.0, .02, snareAge) * smoothstep(.2, .15, snareAge) * (1. - calm);
      return c * (1. + .35 * kick) + blur(uv) * (.25 + .5 * kick);
    }`,
  focus: (own) => [own[12], own[13], 0.066 * own[9]],
  each: ({ signal: s }, m) => {
    const calm = s.quiet,
      rise = calm ? Math.min(1, s.build / s.calm) : 0;
    const passed = Math.max(0, Math.min(1, s.beat - (m.beat ?? s.beat)));
    m.beat = s.beat;
    // The build halves the years every two bars. The beat takes over again after.
    m.extra = calm
      ? (m.extra ?? 0) + passed * (2 ** Math.floor(rise * 4) - 1)
      : Math.round(m.extra ?? 0);
    const now = s.beat + m.extra,
      since = s.dropAge < 32 ? s.dropAge : 32;
    const bend = 0.12 + 0.35 * rise + 0.4 * Math.exp(-since / 6);
    const wide = 1 + 0.35 * Math.exp(-since / 5) + 0.02 * s.bassSlow;
    const own: number[] = [];
    [1, 2, 4, 16].forEach((year, i) => {
      // Kepler's third law gives the size, and his equation the place.
      const size = 0.2 * [1, 1.5874, 2.5198, 6.3496][i],
        e = bend * [1, 0.6, 0.4, 0.15][i],
        mean = ((now / year) % 1) * Math.PI * 2;
      let E = mean;
      for (let k = 0; k < 5; k++) E = mean + e * Math.sin(E);
      const node = i * 1.1 + rise * now * 0.05;
      const x = size * wide * (Math.cos(E) - e),
        y = size * wide * Math.sqrt(1 - e * e) * Math.sin(E);
      own.push(
        x * Math.cos(node) - y * Math.sin(node),
        x * Math.sin(node) + y * Math.cos(node),
      );
    });
    const eighth = Math.floor(now * 8),
      rule = eighth !== m.eighth;
    m.eighth = eighth;
    const ease = (key: string, to: number, by: number) =>
      (m[key] = (m[key] ?? to) + (to - (m[key] ?? to)) * by);
    const side = Math.floor(s.beat / 64 + s.drops) % 2 ? 1 : -1;
    if (s.snares !== m.snares) {
      m.snares = s.snares;
      m.joined = ((m.joined ?? 0) % 16) + 1;
    }
    const shot = Math.floor(s.beat / 16) % 4;
    const zoom = ease(
      "zoom",
      s.dropAge < 16 ? 1.15 : calm ? 1 : [1, 2.5, 1.3, 3.4][shot],
      s.dropAge < 1 ? 1 : calm ? 0.05 : 0.3,
    );
    return [
      ...own,
      // Seen from above, then from lower down, then from above again.
      ease(
        "tip",
        calm ? 0.015 + 0.5 * rise ** 3 : [0.92, 0.45, 0.7, 0.3][shot],
        s.dropAge < 1 ? 1 : 0.05,
      ),
      // Four shots of four bars: the whole chart, then deep inside it.
      zoom,
      rule && s.dropAge > 1 ? 1 : 0,
      s.dropAge < 16 ? 16 : (m.joined ?? 0),
      ease("x", 0.42 * side, 0.04),
      ease("y", calm ? -0.35 : -0.08, 0.04),
      s.dropAge > 0.95 && s.dropAge < 3.5 ? Math.exp(0.5 - s.dropAge) : 0,
      wide,
    ];
  },
} satisfies Scene;
