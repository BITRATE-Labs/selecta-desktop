// Collapse: the life of a star in one phrase. It is cells and threads, never
// fire. The star fills one side and its edge cuts the picture. Its cells are
// black and one of four colours, each as bright as its own band is loud.
// Kick: a cell swells up from below. Hats: hairs along the edge. Snare: loops
// of thread stand up on the edge, and old ones come apart. A breakdown goes nearly dark,
// round a pair of sunspots. The build shrinks the cells and then the star, the
// last beats crush it to nothing, and the drop throws its shell across the
// picture. Every kick after that sends light through the threads. Two bars on,
// what is left is a pulsar, whose two beams sweep them twice a beat, and two
// bars later the dust gathers into the next star.
import { elapsed, ease, type Scene } from "../scene.ts";
import type { Signal } from "../signals";

type Memory = Record<string, number>;

function age(s: Signal, m: Memory, dt: number) {
  // A breakdown ends it early, and the star is there again.
  if (s.drops !== m.drops || s.dropAge < 1) m.over = 0;
  else if (s.quiet) m.over = 1;
  // It stands where it formed, and drifts. Only a drop, which leaves nothing
  // of it, lets it form somewhere else.
  if (s.drops !== m.drops) m.shot = s.drops % 4;
  m.drops = s.drops;
  m.age = (m.age ?? 0) + dt;
}

function collapse(
  s: Signal,
  m: Memory,
  dt: number,
  side: number,
  nova: boolean,
  rise: number,
) {
  const side0 = (m.x ?? side) < 0 ? -1 : 1;
  m.flow =
    (m.flow ?? 0) + dt * (0.5 + 1.6 * s.mid * (1 - s.calm) + 7 * rise ** 2);
  // Off to one side, where the star was crushed. The next one forms there
  // and moves to its own place while it grows.
  if (m.nx === undefined || !nova || s.dropAge < 1) {
    m.nx = Math.min(0.55, Math.max(0.3, Math.abs(m.x ?? 0))) * side0;
    m.ny = Math.min(0.3, Math.max(-0.3, m.y ?? 0));
  }
  if (nova && s.dropAge < 16) m.size = 0;
}

function position(
  m: Memory,
  side: number,
  grown: number,
  nova: boolean,
  calm: boolean,
  rise: number,
) {
  const [px, py, full] = [
    [side * 1.0, -0.35, 1.38],
    [side * 0.55, -1.25, 1.55],
    [side * 1.3, 0.25, 2.1],
    [side * 0.85, 0.8, 1.3],
  ][m.shot];
  return nova
    ? [m.nx + (px - m.nx) * grown, m.ny + (py - m.ny) * grown, full * grown]
    : calm
      ? [
          side * (0.95 - 0.55 * rise),
          -0.3 + 0.35 * rise,
          1.55 - 1.05 * rise ** 1.5,
        ]
      : [px, py, full];
}

export default {
  name: "Collapse",
  common: `
    #define AT vec2(own[0], own[1])
    #define SIZE own[2]
    #define TINT uInk[int(own[3])]
    #define SECOND uInk[int(own[4])]
    #define MANY own[5]
    #define FLOW own[6]
    #define HOT own[7]
    #define NOVA own[8]
    #define PULSAR own[9]
    #define BORN own[10]
    vec3 hot(vec3 c) { return mix(c, luma(c) * vec3(.75, .95, 1.4) * 1.6, HOT); }`,
  warp: `vec3 warp(vec2 uv, vec2 p) { return prev(uv) * mix(.55, .8, NOVA); }`,
  draw: `
    // Cells: how far to the lane between two of them, and dice for this one.
    vec3 cells(vec2 g) {
      vec2 at = floor(g), f = g - at, id;
      float a = 9., b = 9.;
      for (int j = -1; j < 2; j++) for (int i = -1; i < 2; i++) {
        vec2 o = vec2(i, j), dice = rand2(at + o);
        float d = length(o + .5 + .36 * sin(FLOW * (.5 + dice.y) + dice * TAU) - f);
        if (d < a) { b = a; a = d; id = at + o; } else b = min(b, d);
      }
      return vec3(b - a, rand2(id + 31.));
    }
    // Many faint stars and few bright ones, in drifts, with dust between them.
    vec3 sky(vec2 p) {
      float drift = fbm(p * .9 + 3.), lane = smoothstep(-.25, .5, drift - .5 * abs(p.y - LEAN * p.x - .1));
      vec3 c = mix(TINT, SECOND, .5 + .5 * snoise(p * .6)) * lane * lane * (.035 + .02 * snoise(p * 5.));
      for (int i = 0; i < 3; i++) {
        float n = i < 1 ? 42. : i < 2 ? 19. : 5.;
        vec2 g = turn(float(i) * .7) * p * n, id = floor(g), dice = rand2(id + float(i) * 40.);
        float is = rand(id + 9.), size = i < 2 ? .1 : .035;
        float on_ = step(1. - (i < 2 ? .04 + .5 * lane * lane : .22), is);
        float far = length(fract(g) - .2 - .6 * dice), twinkle = hat * step(.7, dice.x);
        c += mix(BONE, mix(TINT, vec3(.6, .8, 1.3), dice.y), .5) * on_ * pow(dice.y, 3.) * (smoothstep(size, 0., far) * 2.2 + (i < 2 ? 0. : .012 / (far * far * 60. + .02))) * (.7 + 2. * twinkle);
      }
      return c;
    }
    // A place on the ball, laid flat so that cells crowd towards its edge.
    vec2 flat_(vec2 q) { float r = min(length(q), .9999); return q * asin(r) / max(r, 1e-3); }
    // Threads of what the star is made of. n is how fine, far runs along them.
    float threads(vec3 g) {
      g += .5 * snoise(g * .6 + 4.);
      float a = 1. - abs(snoise(g)), b = 1. - abs(snoise(g * 2.3 + 7.));
      return pow(a, 14.) + .5 * pow(b, 16.) * a;
    }
    vec3 body(vec2 q, float r) {
      float z = sqrt(1. - r * r);
      vec2 s = flat_(q), seen = -AT / SIZE, mid_ = flat_(seen * min(1., .7 / max(length(seen), .01)));
      // The kick lifts one patch from below, and its cells swell.
      vec2 up = mid_ + (rand2(vec2(kicks, 4)) - .5) * vec2(1., .8), o = s - up;
      float lift = exp(-kickAge * 4.) * (1. - calm), near = exp(-dot(o, o) * 14.);
      vec2 g = up + o * (1. - .45 * near * lift);
      g += .05 * vec2(snoise(g * 3.), snoise(g * 3. + 9.));
      vec3 cell = cells(g * MANY * 2.6 + vec2(FLOW * .15, 0));
      // Wide fields of it glow and wide fields are nearly out.
      float field = smoothstep(-.35, .75, snoise(vec3(g * 1.7, FLOW * .05)) + .35 * (bass - .5));
      float level = spec(fract(cell.y * 3.1) * .75 + .03);
      float heat = (.05 + .1 * cell.z + .8 * level * level) * (.25 + 1.1 * field) + 1.1 * near * lift + .14 * kick * field * (1. - calm);
      vec3 c = mix(TINT, BONE, clamp(heat * 1.1 - .2, 0., 1.)) * heat * smoothstep(.03, .22, cell.x);
      // Threads comb over it, along the slant.
      float comb = threads(vec3(g.x - LEAN * g.y, (g.y + LEAN * g.x) * .35, FLOW * .02) * 5.5);
      c += mix(TINT, BONE, .25 + .6 * field) * comb * (.1 + 1.3 * field * field) * (.5 + .9 * mid + kick) * (1. - .7 * calm);
      if (calm > .01) {
        // A spot, black in the middle, with threads that lean into it, and a
        // trail of pores behind it along the slant.
        c *= mix(1., .2 + .3 * bass, calm);
        vec2 d = s - mid_;
        d += .05 * vec2(snoise(d * 5.), snoise(d * 5. + 7.));
        float far = length(d * vec2(1., 1.35)) / .16, a = atan(d.y, d.x);
        float thread = pow(.5 + .5 * snoise(vec3(vec2(cos(a), sin(a)) * 11., far * .5 - FLOW * .12)), 2.);
        float ring = smoothstep(.95, 1.2, far) * smoothstep(3., 1.4, far + .5 * thread);
        c = mix(c, vec3(0), calm * smoothstep(2.8, 1.8, far));
        c += mix(TINT, BONE, thread * .8) * thread * ring * calm * (.45 + 1.4 * past(fract(a / TAU + .5) * .8, .05));
        for (int i = 1; i < 6; i++) {
          vec2 o_ = s - mid_ - vec2(LEAN, 1.) * -.17 * float(i + 1) - .09 * (rand2(vec2(i, 8)) - .5);
          c *= 1. - calm * smoothstep(1.2, .8, length(o_ + .012 * snoise(o_ * 30.)) / (.01 + .035 * rand(float(i) + 70.)));
        }
      }
      // It darkens and deepens towards the edge.
      return hot(mix(TINT * luma(c) * 1.8, c, pow(z, .6))) * pow(z, .5);
    }
    vec3 nova(vec2 p) {
      vec2 o = p - AT, dir = normalize(o + 1e-5);
      float r = length(o), out_ = .1 + 1.75 * (1. - exp(-dropAge * .38)) + .09 * dropAge;
      // The shell runs ahead in fingers.
      float finger = snoise(vec3(dir * 2.2, 1.)) * .16 + pow(1. - abs(snoise(vec3(dir * 6., 5.))), 4.) * .1;
      float edge = out_ * (1. + finger) * (1. - .85 * BORN), far = r / edge;
      float in_ = smoothstep(1.02, .94, far), web = threads(vec3(dir * 3.2, far * 2.4)) * in_ * smoothstep(.03, .3, far) * mix(exp(-.25 * max(dropAge - 8., 0.)), .8, BORN);
      float fresh = exp(-dropAge * .3), side = smoothstep(-.35, .35, snoise(vec3(dir * 1.7, far * 1.5 + 3.)));
      vec3 dye = mix(TINT, SECOND, side);
      // Light on its way out, once for every kick.
      float lit = exp(-pow((r - kickAge * 2.6) * 7., 2.)) * exp(-kickAge * 1.6);
      float glow_ = .22 + 1.1 * fresh + 3.4 * lit + .5 * spec(fract(atan(o.y, o.x) / TAU + .5) * .8);
      // The pulsar's two beams, a full turn every beat.
      float sweep = beat * TAU, aside = abs(dot(dir, vec2(-sin(sweep), cos(sweep))));
      float beam = exp(-pow(aside / .1, 2.)) * PULSAR;
      vec3 c = mix(dye, BONE, clamp(lit + .8 * fresh, 0., .8)) * web * (glow_ + 5. * beam);
      c += mix(dye, BONE, .75) * glow((far - 1.) * edge, .004 + .008 * fresh) * (.5 + 2.2 * fresh + 2. * lit) * exp(-dropAge * .03);
      c += BONE * .1 * beam * exp(-r * 1.1) + BONE * .35 * lit * exp(-r) * .3;
      // What is left of the star: very small and very bright.
      float dot_ = r - .016 - .008 * kick;
      c += vec3(.8, .95, 1.3) * (smoothstep(.003, -.003, dot_) * 3. + exp(-max(dot_, 0.) * 30.) * (.35 + kick + 2. * fresh));
      return c;
    }
    vec4 draw(vec2 uv, vec2 p) {
      // Four pictures share the samples.
      float turnNo = mod(floor(time * 60.), 4.);
      p += (vec2(mod(turnNo, 2.), floor(turnNo * .5)) - .5) * vec2(1, turnNo < 2. ? 1. : -1.) / res.y;
      vec3 c = vec3(0);
      if (length(p - AT) > SIZE) c += sky(p);
      if (NOVA > .5) c += nova(p) * (1. - BORN * BORN);
      if (SIZE > .004) {
        vec2 q = (p - AT) / SIZE;
        float r = length(q), a = atan(q.y, q.x), high_ = (r - 1.) * SIZE;
        if (r < 1.) c = body(q, r);
        else {
          // Hairs along the edge, all leaning one way.
          float n = 900., lean = a + high_ * .9, no = floor(lean / TAU * n), x = abs(fract(lean / TAU * n) - .5);
          float die = rand(vec2(no, 2)), clump = smoothstep(.0, .9, snoise(vec2(lean * 7., FLOW * .1)));
          float tall = (.008 + .3 * clump * clump * past(die * .7 + .25, .02) * die + .14 * hat * step(.8, rand(vec2(no, hats)))) * min(SIZE, 1.) * (1. - .6 * calm);
          c += hot(mix(TINT, BONE, .4)) * smoothstep(.4, .1, x) * smoothstep(tall, tall * .2, high_) * (.8 + 2. * hat);
          c += hot(TINT) * exp(-high_ * 26. / SIZE) * (.35 + .8 * kick);
          c += mix(TINT, BONE, .4) * smoothstep(.02, 0., high_) * (.12 + .5 * clump);
          // Loops of glowing thread stand on the edge, no two alike. Each lives
          // four snares: it rises, it stands, it sways, it comes apart.
          float seen = atan(-AT.y, -AT.x);
          for (int i = 0; i < 9 && high_ < .95; i++) {
            float k = float(i), life = snares + k, stage = mod(life, 4.), seed = floor(life / 4.) * 13. + k;
            vec3 die_ = rand3(vec3(seed, k, 5)), more = rand3(vec3(seed, k, 9));
            float where = seen + (die_.x - .5) * 2.2 / max(SIZE, .5);
            vec2 dir = vec2(cos(where), sin(where)), o = p - AT - dir * SIZE * .995;
            float u = dot(o, vec2(-dir.y, dir.x)), v = dot(o, dir);
            if (v < -.05) continue;
            float w = .03 + .2 * die_.y * die_.y, tall_ = w * (1.1 + 2.2 * die_.z), rise = stage < 1. ? 1. - exp(-snareAge * 7.) : 1.;
            float gone = stage > 2.5 ? smoothstep(0., .9, snareAge) : 0.;
            tall_ *= rise * (1. + .5 * gone);
            // Most of the sky is nowhere near it.
            if (v > tall_ * 1.3 + .06 || abs(u + (more.x - .5) * 1.1 * v) > w * 1.7 + .06) continue;
            // It leans, and the wind up there bends it.
            u += (more.x - .5) * 1.1 * v + .35 * w * snoise(vec2(v * 4. + seed, FLOW * .25));
            v += .3 * w * snoise(vec2(u * 7. + seed, FLOW * .2 + 5.));
            vec2 e = vec2(u / w, v / max(tall_, .01));
            float along = atan(e.y, e.x) / PI;
            // Three strands twist round each other and meet at the feet.
            float strand = 9.;
            for (int j = 0; j < 3; j++)
              strand = min(strand, abs(length(e) - 1. + .13 * sin(along * (6. + 5. * more.y) + float(j) * 2.1 + FLOW * .6) * sin(clamp(along, 0., 1.) * PI)));
            strand *= min(w, tall_);
            float torn = step(gone * 1.15, .1 + rand(vec2(floor(along * 26.), seed)));
            // Bright at the feet, and light runs over it with the sound.
            float heat = (.35 + 1.1 * past(clamp(along, 0., 1.) * .6 + .05, .04 + .1 * more.z)) * (1.4 - sin(clamp(along, 0., 1.) * PI) * .7);
            vec3 dye = mix(mix(TINT, SECOND, more.z), BONE, .2 + .5 * exp(-snareAge * 5.) * step(stage, .5));
            c += dye * (smoothstep(.0035, .0005, strand) * 2.2 + .5 * exp(-strand * 130.)) * heat * torn * (1. - gone) * (1. - .75 * calm) * smoothstep(-.05, .0, v);
          }
        }
      }
      return vec4(c * mix(.45, .2, NOVA), 0);
    }`,
  show: `
    vec3 show(vec2 uv, vec2 p) { return prev(uv) + blur(uv) * (.3 + .35 * kick); }`,
  focus: ([x, y, size, , , , , , nova]) =>
    nova && size < 0.05 ? [x, y, 0.07] : [x, y, Math.max(0.05, size)],
  each: ({ signal: s }, m) => {
    const dt = elapsed(m, s.time);
    age(s, m, dt);
    const calm = s.quiet && !(s.dropAge < 1),
      rise = calm ? Math.min(1, s.build / s.calm) : 0,
      shot = m.shot,
      drift = Math.sin(m.age * 0.09),
      // A shell for two bars, then a pulsar for two, then the dust falls in on
      // it and it is a star again.
      nova = !m.over && s.dropAge < 24,
      born = nova ? Math.max(0, (s.dropAge - 16) / 8) : 1,
      side = s.drops % 2 ? 1 : -1;
    collapse(s, m, dt, side, nova, rise);
    const grown = born * born * (3 - 2 * born);
    // Over the last beats before a drop it falls in on itself.
    const crush = s.due < 8 ? Math.max(0, s.due - 0.7) / 7.3 : 1;
    const [x, y, size] = position(m, side, grown, nova, calm, rise);
    const cut = nova ? 220 : 2500;
    const look = (s.phraseIndex + s.drops) % 4;
    return [
      ease(m, dt, "x", x, cut) + 0.07 * drift,
      ease(m, dt, "y", y, cut) + 0.05 * Math.cos(m.age * 0.07),
      ease(m, dt, "size", size, cut) * crush ** 0.8 * (1 + 0.03 * s.kick),
      look,
      (look + 1 + (s.drops % 2)) % 4,
      ease(m, dt, "many", calm ? 13 + 17 * rise : [13, 16, 14, 18][shot], 700),
      m.flow % 900,
      ease(m, dt, "hot", s.due < 8 ? 1 : rise ** 3, 150),
      nova ? 1 : 0,
      nova ? Math.min(1, Math.max(0, (s.dropAge - 8) / 2)) : 0,
      born,
    ];
  },
} satisfies Scene;
