// Undertow: nothing but the picture pouring into itself, in the spirit of
// MilkDrop. No object and no middle. The sound is the ink: scope lines lie
// across the whole frame, spectrum studs flash on the hits and the frame's own
// edges bleed colour in. Every pass moves the last picture by a warp equation,
// sharpens it until it grows ridges and worms by itself, and turns its hue.
// Every four bars takes another equation, melting out of the one before. Kick
// punches the zoom, in and out by turns. Bass sets how coarse the growth is and
// how far space bends, mids turn it, a snare drags a comb through it and
// the last ones of a phrase turn it inside out. A breakdown runs slow and deep.
import type { Scene } from "../scene";

const EQUATIONS = 8;
export default {
  name: "Undertow",
  steeps: true,
  common: `
    #define EQ own[0]
    #define NEXT own[1]
    #define BLEND own[2]
    #define PUNCH own[3]
    #define SLANT own[4]
    #define PAINT own[5]
    #define PULL own[6]
    #define SPINS own[7]
    #define WAY own[8]
    #define loud (1. - calm)
    // The picture holds amounts of three inks, not colours: ridges can swap
    // inks as they travel and still never leave the phrase's own palette.
    vec3 dye(float i) { i = mod(floor(i), 3.); return i < 1. ? vec3(1, 0, 0) : i < 2. ? vec3(0, 1, 0) : vec3(0, 0, 1); }
    // As strong as it goes: pale ink turns to fog on so much of the picture.
    vec3 deep(vec3 c) { float low = min(c.r, min(c.g, c.b)); c = c - low * .8; return c * .95 / max(max(c.r, max(c.g, c.b)), .05); }
    vec3 paint(vec3 c) {
      // The track's two colours, and one of the logo's for the rare third.
      vec3 a = deep(tint(0.)), b = deep(tint(.5)), d = uInk[int(PAINT)];
      // One ink wins each spot, or three of them add up to pastel.
      float sum = c.r + c.g + c.b;
      vec3 w = pow(max(c, 0.), vec3(2.5));
      c = w / max(w.r + w.g + w.b, 1e-6) * min(sum * .75, 1.1);
      vec3 cold = vec3(luma(c)) * vec3(.05, .4, 1.);
      return mix(a * c.r * 1.3 + b * c.g * 1.2 + d * c.b, a * c.r * .25 + cold, calm * .7);
    }
    // One river across the frame: coarse in its middle, fine at its banks, and
    // black beyond them.
    float weather(vec2 p) {
      vec2 q = turn(-.3 + .5 * sin(midTime * .05 + phraseIndex * 2.)) * p;
      float bed = .4 * sin(q.x * 1.2 + midTime * .15 + phraseIndex * 3.) + .3 * snoise(vec3(q * .7, midTime * .08));
      return exp(-pow((q.y - bed) / (.6 + .1 * kick), 2.));
    }`,
  warp: `
    // Where this spot of the new picture comes from in the last one.
    vec2 equation(vec2 p, float n) {
      float r = length(p), a = atan(p.y, p.x), t = midTime * .6;
      float b = .25 + 1.1 * bass;
      if (n < 1.) return turn(.03 * sin(r * 5. - t * 2.) * b + SPINS) * p * (1. - .012 * PULL);
      if (n < 2.) return p + curl(p * .9, t * .2) * .006 * b - vec2(.004, 0) * PULL;
      if (n < 3.) {
        // Folded over three mirrors that keep turning.
        vec2 q = turn(t * .15) * p;
        q.x = abs(q.x + .35) - .35; q = turn(1.05) * q; q.x = abs(q.x + .5) - .5;
        return mix(p, turn(-1.05 - t * .15) * q, .06 + .1 * b) * (1. + .01 * PULL);
      }
      if (n < 4.) {
        vec2 q = p;
        for (float i = 0.; i < 4.; i++) {
          vec2 o = p - vec2(1.1, .6) * sin(vec2(.7, 1.1) * t * .5 + i * vec2(1.6, 2.7));
          q += vec2(-o.y, o.x) * (mod(i, 2.) * 2. - 1.) * .014 * b / (dot(o, o) * 3. + .12);
        }
        return q * (1. - .004 * PULL);
      }
      if (n < 5.) {
        // Slabs slide past each other.
        vec2 q = turn(SLANT) * p;
        q.x += (mod(floor(q.y * 3.5 + t * .3), 2.) * 2. - 1.) * .014 * b;
        q.y += .008 * sin(q.x * 6. + t) * b;
        return turn(-SLANT) * q * (1. - .005 * PULL);
      }
      if (n < 6.) return p * (1. - .016 * PULL * (1. + .9 * sin(a * 5. + t + r * 4.)));
      if (n < 7.) {
        // The plane rolls up like a wave.
        float k = .5 * sin(p.x * 1.6 + t);
        return p + vec2(.012 * cos(p.y * 4. - t), .02 * (p.y - k) * cos(p.x * 3. + t)) * b * 1.4 + vec2(0, .004) * PULL;
      }
      return p - .014 * b * sin(p.yx * vec2(5.5, 4.5) + vec2(t, -t * 1.3)) - .007 * sin(p.yx * 13. + t * 2.) * b;
    }
    vec3 warp(vec2 uv, vec2 p) {
      vec2 q = BLEND <= 0. ? equation(p, EQ) : mix(equation(p, EQ), equation(p, NEXT), BLEND);
      q *= 1. - .055 * kick * PUNCH * loud;
      // The snare drags a comb through all of it.
      if (snareAge < .1) {
        vec2 comb = vec2(cos(snares * 2.4), sin(snares * 2.4)), across = vec2(-comb.y, comb.x);
        float tooth = sin(dot(p, across) * (9. + 14. * rand(snares))) ;
        q += comb * tooth * abs(tooth) * .045 * (1. - snareAge / .1) * loud;
      }
      vec2 at = toUv(q), px = vec2(res.y / res.x, 1.) * mix(.006, .012, bassSlow) * (2.6 + 15. * pow(weather(p), 3.) * (.55 + .45 * snoise(vec3(p * .8, midTime * .1))));
      vec3 c = prev(at), near_ = vec3(0);
      for (int i = 0; i < 6; i++) near_ += prev(at + px * vec2(cos(float(i) * 1.0472), sin(float(i) * 1.0472)));
      near_ /= 6.;
      // Push away from the neighbours: soft blobs grow ridges, then worms.
      // Only light is sharpened. Colour stays with its neighbours, in fields.
      float l = dot(c, vec3(.4)), soft = dot(near_, vec3(.4)), sharp = clamp(l + (l - soft) * (.35 + .5 * kick), 0., .9);
      c = mix(near_, c, .6);
      c *= sharp / max(dot(c, vec3(.4)), .004);
      // The hue drifts, so depth in the feedback becomes depth in colour.
      float h = (.012 + .05 * snare) * WAY;
      c = mix(c, c.gbr, max(h, 0.)); c = mix(c, c.brg, max(-h, 0.));
      c = mix(vec3(dot(c, vec3(.333))), c, 1.05);
      c = c * .972 - .006;
      return clamp(c, 0., 1.5);
    }`,
  draw: `
    vec4 draw(vec2 uv, vec2 p) {
      vec3 c = vec3(0);
      float cover = 0.;
      // Scope lines right across, each reading its own stretch of the wave.
      vec2 q = turn(SLANT + .15 * sin(time * .3)) * p;
      float lanes = calm > .5 ? 1.1 : 1.7, y = q.y * lanes + .35 * sin(q.x * 1.3 + time * .5), lane = floor(y + .5);
      float amp = wave(fract(q.x * .22 + .5 + lane * .31)) * (.32 + .3 * bass);
      float d = abs(y - lane - amp) / lanes;
      float line = smoothstep(.016 + .02 * kick, .004, d);
      c += dye(mod(lane, 4.) < 1. ? 1. : 0.) * line * (.35 + 1.3 * kick + .3 * mid);
      cover = max(cover, line * .7);
      // Studs over the whole frame, each lit by its own band when a drum hits.
      vec2 grid = p * 3.2 + vec2(0, .5 * mod(floor(p.x * 3.2), 2.)), cell = floor(grid);
      float level = spec(.05 + .85 * rand(cell + floor(kicks)));
      float stud = smoothstep(.36 * level, .36 * level - .07, length(fract(grid) - .5)) * step(.45, level);
      c += dye(rand(cell + 7.) * 1.4) * stud * (.8 * kick * kick + .5 * hat) * loud;
      cover = max(cover, stud * kick * loud);
      // The rim bleeds in, so an inward pull is never fed with black.
      vec2 e = vec2(res.x / res.y, 1.) - abs(p);
      float rim = smoothstep(.02, .0, min(e.x, e.y));
      c += dye(mod(floor(beat / 8.) + step(e.x, e.y), 2.)) * rim * (.3 + .9 * specSlow(.1 + .8 * uv.x));
      cover = max(cover, rim * .5);
      // A build stacks thin rings of light, faster and faster.
      float ringy = abs(fract(length(p) * 2.5 + beat * (1. + floor(build * 3.))) - .5);
      c += dye(2.) * smoothstep(.06, .0, ringy) * build * build * calm * .8;
      return vec4(c, cover);
    }`,
  show: `
    vec3 show(vec2 uv, vec2 p) {
      // Leave the rim that feeds it out of frame.
      uv = (uv - .5) * .955 + .5;
      vec2 o = (uv - .5) * (.004 + .03 * snare * snare);
      vec3 c = vec3(prev(uv + o).r, prev(uv).g, prev(uv - o).b);
      // Deep between the ridges, and where the weather is.
      float l = dot(c, vec3(.4)), w = weather(p);
      c = max(mix(vec3(l), c, 1.25), 0.) * (.05 + 1.7 * smoothstep(.05, .75, l)) * 1.35 * smoothstep(.18, .5, w);
      // The ridges are round and wet: read how they rise from eight steps out,
      // and light them from above on the left.
      vec2 px = vec2(res.y / res.x, 1.) * .0065, g = vec2(0);
      float high_ = l * .5;
      for (int i = 0; i < 12; i++) {
        float a = float(i) * .5236 + .2, far = i % 2 == 0 ? 1. : 2.1;
        vec2 to = vec2(cos(a), sin(a));
        float here = dot(prev(uv + to * px * far * (1. + w)), vec3(.4));
        g += to * here / far;
        high_ += here * .042;
      }
      vec3 n = normalize(vec3(-g * 1.5, 1.));
      float lit = max(dot(n, normalize(vec3(-.5, .7, .55))), 0.), shine = pow(max(dot(n, normalize(vec3(-.28, .42, .86))), 0.), 40.);
      float shade = mix(1., .12 + 1.9 * lit * lit * (.35 + .8 * high_), smoothstep(.04, .3, l) * (.4 + .6 * loud));
      // Between them it is deep water in the same colours, not a hole.
      vec3 below = blur(uv);
      c += below * (.26 + .15 * kick) * smoothstep(.1, .5, w + .25);
      // The last snares of a phrase show the negative of it all, for a sixteenth.
      float flip = step(.92, phrase) * step(snareAge, .085) * loud;
      c = paint(mix(c, max(.8 - c * 1.6, 0.) * vec3(.2, 1., .5), flip));
      // On the hit the water itself lights up, and all of it is wet.
      c = c * shade * 1.3 + paint(blur(uv) + .15) * .9 * exp(-dropAge * 1.4) * step(.001, drop);
      c += mix(BONE, tintNow(.5), .4) * shine * smoothstep(.1, .5, l) * smoothstep(.1, .5, w) * (.35 + .9 * kick) * (1. - flip);
      c *= mix(.4 + 1.15 * kick + .6 * snare + .15 * drop, .45 + .9 * build, calm);
      return c;
    }`,
  each: ({ signal: s }, m) => {
    const dt = Math.min(0.1, Math.max(0, s.time - (m.t ?? s.time)));
    m.t = s.time;
    // Another equation every four bars, and at once on a drop.
    const turnNo = Math.floor(s.beat / 16) + s.drops * 3;
    m.eq ??= turnNo % EQUATIONS;
    m.next ??= m.eq;
    if (turnNo !== m.turn) {
      if (m.turn !== undefined) {
        m.eq = m.next;
        m.next = (m.next + 3) % EQUATIONS;
        m.blend = 0;
      }
      m.turn = turnNo;
    }
    m.blend = Math.min(1, (m.blend ?? 1) + dt / (s.quiet ? 3 : 0.7));
    if (s.kicks !== m.kicks) {
      m.kicks = s.kicks;
      m.punch = s.kicks % 4 === 3 ? -1.3 : 1;
    }
    if (s.snares !== m.snares) {
      m.snares = s.snares;
      m.slant = (m.slant ?? 0) + 0.7;
    }
    m.lean =
      (m.lean ?? 0) + ((m.slant ?? 0) - (m.lean ?? 0)) * Math.min(1, dt * 12);
    const loud = 1 - s.calm;
    return [
      m.eq,
      m.next,
      m.blend,
      m.punch ?? 1,
      m.lean,
      (s.phraseIndex + s.drops) % 4,
      // Pulled in or pushed out, eight bars each; a build winds it up.
      (Math.floor(s.beat / 32) % 2 ? -1 : 1) *
        (0.5 + loud * (0.8 + 1.2 * s.energy) + 2.5 * s.calm * s.build ** 2),
      (0.004 + 0.012 * s.mid * loud + 0.05 * s.calm * s.build ** 2) *
        (s.snares % 2 ? 1 : -1),
      Math.floor(s.beat / 16) % 2 ? 1 : -1,
    ];
  },
} satisfies Scene;
