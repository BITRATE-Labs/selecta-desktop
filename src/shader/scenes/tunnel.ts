// Breakneck: a flight between giant slabs of light in the dark. They are the
// logo's bars, they lean as it leans, and one of its colours is lit at a time:
// the next one on every beat. The space itself is bent into an arc, so a snare
// can throw the whole road round a corner and stand it on its side in two
// pictures. Kick lurches the camera, widens the lens and is the only thing
// that burns white. Bass squeezes the frames, hats chase a light round the
// nearest ones and the recent spectrum runs off along the edges. Every eight
// bars the road stalls, dives and comes out somewhere built differently:
// leaning frames, the whole mark as a gate, or bare pylons. One bar in each
// phrase stands perfectly still.
import type { Scene } from "../scene";

export default {
  name: "Breakneck",
  simSize: [960, 540],
  common: `
    const float FAR = 46.;
    #define CZ own[0]
    #define CURVE vec2(own[1], own[2])
    #define SPEED own[3]
    #define ROLL own[4]
    #define NOW own[5]
    #define NEXT own[6]
    #define SWAP own[7]
    #define OPEN own[8]
    #define LENS own[9]
    #define FIRED own[10]
    #define PINCH own[11]
    #define SPIN own[12]
    #define HALL own[13]
    #define FRESH own[14]
    // The road is a piece of a circle. Where it is, far along from here.
    vec3 road(float far) {
      float k = max(length(CURVE), .002);
      return vec3(CURVE / k * (1. - cos(far * k)) / k, sin(far * k) / k);
    }
    // A point next to the road: across it in xy, along it in z.
    float squash;
    vec3 unbend(vec3 p) {
      float k = max(length(CURVE), .002), R = 1. / k;
      vec2 u = CURVE / k;
      float a = dot(p.xy, u), l = length(vec2(p.z, R - a));
      squash = clamp(l * k, .2, 1.);
      return vec3(p.xy + u * (R - l - a), atan(p.z, R - a) * R);
    }
    float place(float s) { return s > SWAP ? NEXT : NOW; }
    // Left behind by map for whoever lights the point.
    float gate, along, seam, round_;
    float middle(vec3 q) { return max(min(q.x, q.y), min(max(q.x, q.y), q.z)); }
    float map(vec3 p) {
      p = unbend(p);
      along = p.z;
      float kind = mod(place(p.z), 10.), w = CZ + p.z;
      float big = kind == 1. ? 6. : kind == 2. ? 2.6 : 3.4;
      float k = floor(w / big), lz = w - (k + .5) * big;
      gate = mod(k, 240. / big);
      float way = mod(gate, 2.) * 2. - 1.;
      p.xy = turn(ROLL) * p.xy;
      round_ = atan(p.y, p.x) / TAU;
      float R = 1.55 * (1. - .3 * bass) * (1. + OPEN), d;
      p.x -= LEAN * p.y;
      if (kind == 1.) {
        // The logo as a gate, far too big. It splits down the middle at the
        // last moment to let us by.
        p.xy /= 1.15 + OPEN * .7;
        float right = step(0., p.x);
        p.x -= (right * 2. - 1.) * 1.5 * smoothstep(11., 3., along) * (1. - .35 * bass);
        if (OWN) {
          float big_ = 2.5 / logoHalf.y;
          vec2 o = vec2(p.x + LEAN * p.y, p.y) / big_;
          // Nothing of the other half may cross the gap.
          float f = max(ownFlat(o) * big_, (1. - 2. * right) * p.x);
          vec2 w = vec2(f, abs(lz) - .45);
          d = (length(max(w, 0.)) + min(max(w.x, w.y), 0.)) * .87;
          seam = max(abs(w.x), abs(w.y));
        } else {
          float bar = clamp(floor(p.x / 1.5), right * 2. - 2., right * 2. - 1.);
          float tall = 2.5 + 1.8 * past(.1 + .2 * (bar + 2.), clamp(along / 60., 0., 1.));
          vec3 q = abs(vec3(p.x - (bar + .5) * 1.5, p.y, lz)) - vec3(.43, tall, .45);
          d = (length(max(q, 0.)) + min(max(q.x, max(q.y, q.z)), 0.)) * .87;
          seam = abs(middle(q));
          gate = mod(bar + 2. + k, 240.);
        }
      } else if (kind == 2.) {
        // Pylons to the sky, left and right by turns, and more behind them.
        float out_ = abs(p.x + way * .55) - 1.35 * (1. - .2 * bass) - OPEN;
        float x = out_ > 1.4 ? mod(out_, 2.8) - 1.4 : out_ - .5;
        vec2 q = abs(vec2(out_ > 1.4 ? x : out_ - .35, lz)) - vec2(.35, .5);
        d = (length(max(q, 0.)) + min(max(q.x, q.y), 0.)) * .85;
        seam = max(abs(q.x), abs(q.y));
        // Rungs of heard sound climb them.
        seam = min(seam, .02 + abs(fract(p.y * .5 - floor(beat) * .25) - .5) * 2.);
      } else {
        // Four slabs make a frame, each with its own colour.
        float wedge = TAU / 4.;
        p.x += (mid - .5) * .6 * way;
        float s = floor(atan(p.y, p.x) / wedge + .5);
        vec2 q = turn(-s * wedge) * p.xy;
        float tip = kind > 2.5 ? .9 : 0.; // the later ones cross like a hash
        vec3 v = abs(vec3(q.y, q.x - R - .14, lz)) - vec3(R + .28 + tip, .14, .6);
        d = (length(max(v, 0.)) + min(max(v.x, max(v.y, v.z)), 0.)) * .87;
        seam = max(abs(v.z), abs(v.y));
        gate = mod(gate + s + 4., 240.);
      }
      return min(d, big * .5 - abs(lz) + .12) * squash;
    }
    // The road runs off to one side of the picture, never into its middle.
    #define OFF vec2(mod(NOW, 2.) < 1. ? -.45 : .45, .14)
    vec3 ray(vec2 p) { return normalize(vec3(p - OFF, LENS)); }
    // The slab's own colour. One in four is lit, the next one on each beat.
    vec3 ink(float which) { return mix(uInk[int(mod(which, 4.))], BONE * .5, calm * .3); }
    float turnOf(float which) { return mix(step(abs(mod(which - floor(beat), 4.) - 0.), .5), .45, calm); }
    // Light leaving the point map was last asked about.
    vec3 neon(float t) {
      float s = max(along, 0.), wide = .034 + .0024 * t + .03 * kick;
      float line = smoothstep(wide, wide * .35, seam), halo = exp(-seam * 9.);
      float heard = past(fract(gate * .23) * .7 + .04, clamp(s / 70., 0., 1.));
      float on_ = turnOf(gate), white = 0.;
      float glow_ = (.1 + 1.2 * heard * heard) * (.5 + 1.3 * on_);
      // The kick runs away down the road, the one before it still ahead.
      float a = s - kickAge * 46., b = s - FIRED;
      white = (exp(-a * a * (a > 0. ? .8 : .16)) * exp(-kickAge * 2.) + .5 * exp(-b * b * .1) * step(.01, FIRED)) * (1. - .7 * calm);
      glow_ += 2.5 * white;
      // The snare is on us at once, and gone.
      float hit = snare * exp(-snareAge * 9. - s * (.08 + 2.5 * snareAge)) * (1. - .6 * calm);
      vec3 c = ink(gate) * glow_ * smoothstep(.2, 1.4, t) * (line + .16 * halo);
      // The lit slab is a sheet of flat colour, not just an outline.
      c += ink(gate) * mix(.05, .5 + .6 * kick, on_) * smoothstep(.3, 2., t) * (1. - calm);
      c += mix(ink(gate) * 2., BONE, .35) * 4. * white * line * smoothstep(.2, 1.4, t) + ink(gate) * hit * (8. * line + 1.3 * halo);
      // Hats: a white light that steps round the frames beside us.
      float step_ = fract(round_ - hats * .125 + gate * .5);
      c += vec3(1) * 7. * hat * step(.1, kickAge) * step(.1, snareAge) * step(step_, .15) * line * smoothstep(12., 8., s);
      return c;
    }`,
  sim: `
    vec4 sim(vec2 uv, vec2 p) {
      vec3 rd = ray(p); float t = .1; int i = 0;
      for (; i < 64; i++) {
        float d = map(rd * t);
        if (d < .0015 * t || t > FAR) break;
        t += d * .9;
      }
      return vec4(min(t, FAR), float(i) / 64., 0, 1);
    }`,
  warp: `
    vec3 warp(vec2 uv, vec2 p) {
      vec3 far = road(7.);
      vec2 to = far.xy / max(far.z, 1.) * LENS + OFF;
      p = to + (p - to) * (1. - clamp(SPEED * .0035, -.07, .09));
      // Nothing trails in from outside the picture.
      vec2 at = toUv(p), in_ = step(abs(at - .5), vec2(.5));
      return prev(at) * .9 * in_.x * in_.y;
    }`,
  draw: `
    // Outside: a hall of lit logo bars far too big to be there.
    vec3 hall(vec3 rd) {
      vec2 c = turn(ROLL * .5) * rd.xy / max(abs(rd.z), .05);
      float z = min(13. / max(length(c), .02), 150.);
      vec2 u = vec2(atan(c.y, c.x) / TAU * 14., (CZ * 1.5 + z * sign(rd.z)) / 12.);
      vec2 id = floor(u), f = fract(u) - .5;
      f.x += f.y * LEAN;
      vec3 r = rand3(vec3(mod(id.x, 14.), mod(id.y, 30.), 4));
      float level = past(r.x * .8, clamp(z / 150., 0., 1.));
      vec2 soft = clamp(fwidth(u) * 1.3, .008, .4), e = vec2(.27, .44) - abs(f);
      float in_ = smoothstep(0., soft.x, e.x) * smoothstep(0., soft.y, e.y);
      float edge = in_ * (1. - smoothstep(.02, .02 + soft.x, e.x) * smoothstep(.01, .01 + soft.y, e.y));
      float fill = in_ * smoothstep(level + soft.y, level - soft.y, f.y + .5);
      along = 0.;
      return ink(id.x) * (.3 + turnOf(id.x)) * (edge * (.8 + 3. * kick) + fill * (.05 + 1.1 * level * level)) * exp(-z * .014);
    }
    vec4 draw(vec2 uv, vec2 p) {
      vec3 rd = ray(p);
      // Start a little before the nearest of the coarse depths around us.
      vec2 px = 1. / vec2(960, 540);
      float t = min(simAt(uv).x, min(min(simAt(uv + px).x, simAt(uv - px).x),
        min(simAt(uv + px * vec2(1, -1)).x, simAt(uv - px * vec2(1, -1)).x)));
      t = max(t * .985 - .03, .05);
      for (int i = 0; i < 20; i++) {
        float d = map(rd * t);
        if (d < .0007 * t || t > FAR) break;
        t += d * .9;
      }
      vec3 c = vec3(0);
      if (t < FAR * .97) {
        vec3 at = rd * t;
        map(at);
        float haze = exp(-t * mix(.065, .09, calm));
        c = neon(t);
        // How the distance changes along each axis, from three steps out.
        float eps = .0012 * t + .0006, here = map(at);
        vec3 nor = vec3(map(at + vec3(eps, 0, 0)), map(at + vec3(0, eps, 0)), map(at + vec3(0, 0, eps))) - here;
        nor = normalize(nor + 1e-6);
        // Black glass: the other frames' edges show in it.
        vec3 re = reflect(rd, nor), from = at + nor * .03;
        float far = .05, rim = pow(1. - max(dot(nor, -rd), 0.), 3.);
        for (int i = 0; i < 16 && far < 14.; i++) {
          float d = map(from + re * far);
          if (d < .01) { c += min(neon(t + far), 4.) * (.2 + .8 * rim) * exp(-far * .12); break; }
          far += max(d, .02);
        }
        c *= haze;
      } else if (HALL > .01) c = hall(rd) * HALL;
      // The build pushes blades of light out of the far end.
      vec3 end = road(12.);
      vec2 e = rd.xy / max(rd.z, .05) - end.xy / max(end.z, 1.);
      // A slit that leans like everything else here, opened by the build.
      float slit = abs(e.x - LEAN * e.y), tall_ = .06 + 1.6 * build * build;
      along = 99.;
      c += BONE * calm * smoothstep(tall_, 0., abs(e.y)) * (.35 * glow(slit, .01) + build * build * (4. * exp(-slit * mix(60., 9., build * fract(beat + .999)))));
      return vec4(c, 1. - .38 - .12 * kick);
    }`,
  show: `
    vec3 show(vec2 uv, vec2 p) {
      // For three pictures a snare cuts the frame in slabs and shoves them.
      mat2 cut = turn(mod(snares, 2.) < 1. ? -.28 : 1.29);
      float row = floor(dot(p, cut[0]) * 2.2 + rand(snares) * 4.);
      vec2 r = rand2(vec2(row, snares));
      p += cut[1] * (r.x < .5 ? -1. : 1.) * (.35 + .4 * r.y) * step(snareAge, .045) * step(calm, .5);
      // On the last beat of some bars in a drop the world folds in on itself.
      if (dropAge < 16. && bar > .75 && mod(beat, 16.) < 8.) p = kaleido(turn(snares) * p, 3. + mod(snares, 3.));
      vec2 at = toUv(p), off = p * .007 * kick;
      vec3 c = vec3(prev(at + off).r, prev(at).g, prev(at - off).b) + blur(at) * (.55 + .8 * kick);
      c *= mix(.6 + .2 * drop + .9 * kick + 1.1 * snare, 1., calm);
      // The end of a build strobes.
      c *= 1. + 2.5 * step(.6, build) * step(.5, fract(beat * 4.));
      float d = length(p), hit = exp(-dropAge * 1.6);
      along = 0.;
      // The road floods with the logo's colour, and drains over a bar.
      float flood = exp(-dropAge * .5) * step(dropAge, 16.);
      vec3 dye = mix(uInk[0], uInk[1], .5 + .5 * sin(d * 3. - dropAge * 2.));
      c = mix(c, dye * (luma(c) * 2.2 + .14), .85 * flood);
      c += ink(floor(beat)) * hit * 7. * exp(-dropAge * 9. - d);
      // A new place opens with a ring too.
      c += ink(floor(beat)) * 1.5 * exp(-FRESH * 2.5) * step(2., dropAge) * glow(d - FRESH * 2.4, .02 + .05 * FRESH) * (1. - calm);
      return c * (1. - .12 * dot(p, p));
    }`,
  // The end of the road, as warp finds it.
  focus: (own) => {
    const [, kx, ky, , , now, , , , lens] = own,
      k = Math.max(0.002, Math.hypot(kx, ky)),
      side =
        ((1 - Math.cos(7 * k)) / k / k / Math.max(1, Math.sin(7 * k) / k)) *
        lens;
    return [kx * side + (now % 2 < 1 ? -0.45 : 0.45), ky * side + 0.14, 0.12];
  },
  each: ({ signal: s }, m) => {
    const dt = Math.min(0.1, Math.max(0, s.time - (m.t ?? s.time)));
    m.t = s.time;
    const loud = 1 - s.calm;
    // The ride is counted from the last drop: 64 beats, in two halves.
    const at = s.dropAge < 999 ? s.dropAge : s.beat,
      ride = at % 64,
      half = at % 32,
      place = (n: number) => n % 4;
    const between = (x: number, a: number, b: number) => x >= a && x < b;
    const live = !s.quiet,
      stall = live && between(half, 29, 31),
      dive = live && half >= 31,
      back = live && between(ride, 20, 24),
      loop = live && between(half, 8, 16),
      out = live && between(ride, 40, 44);
    // What is round us. The next place is already ahead during the dive.
    const n = Math.floor(at / 32);
    if (m.n === undefined || (live && n !== m.n)) {
      m.now = m.next = place(n);
      m.swap = -9;
      m.n = n;
      m.fresh = 0;
    } else if (stall && m.next === m.now) {
      m.next = place(n + 1);
      m.swap = 24;
    }
    m.fresh = m.fresh + dt * 3;
    let speed =
      1 +
      10 * s.build * s.build +
      loud * (0.8 + 1.2 * s.energy + 2 * s.drop + 27 * s.kick) +
      loud * 14 * Math.exp(-half * 0.8);
    // One bar in sixteen everything stands still, and only the light plays.
    const frozen = live && between(ride, 44, 48);
    if (stall) speed *= 0.1;
    if (dive) speed = 26;
    if (back) speed *= -1.2;
    if (frozen) speed = 0;
    m.z = ((((m.z ?? 0) + speed * dt) % 240) + 240) % 240;
    m.swap -= speed * dt;
    const ease = (key: string, to: number, rate: number) =>
      (m[key] =
        (m[key] ?? to) + (to - (m[key] ?? to)) * Math.min(1, dt * rate));
    // Corners: each snare throws the road another way, then it straightens.
    const heading = (s.snares * 3 * Math.PI) / 4 + Math.floor(s.snares / 3);
    const hard = dive
      ? 0.2
      : stall || frozen
        ? 0.012
        : 0.03 + loud * ((loop ? 0.13 : 0) + 0.24 * s.snare ** 0.6);
    const kx = ease("kx", dive ? 0 : Math.cos(heading) * hard, 40),
      ky = ease("ky", dive ? -hard : Math.sin(heading) * hard, 40);
    // It stands upright, on its slant or on its side, never in between.
    if (!frozen) m.stood = [0, 0.28, Math.PI / 2, -0.28][s.snares % 4];
    const roll = ease("roll", m.stood ?? 0, 45);
    if (s.kicks !== m.kicks) {
      m.fired = m.kicks === undefined ? 0 : (m.light ?? 0);
      m.light = 0;
      m.kicks = s.kicks;
    }
    m.light += 46 * dt;
    if (m.fired) m.fired += 46 * dt;
    const open = ease(
      "open",
      out ? 5 : live && s.dropAge < 16 ? 0.9 : 0,
      out ? 9 : 5,
    );
    const lens =
      0.95 +
      0.25 * s.calm -
      0.32 * s.kick * loud -
      (dive ? 0.3 : 0) +
      (stall ? 0.35 : 0);
    // The throat shuts and turns inside out once every 16 beats.
    const shut = 34 - ((at % 16) - 8) * 7;
    return [
      ...[m.z, kx, ky, speed, roll, m.now, m.next, m.swap],
      ...[open, ease("lens", lens, 45), m.fired, at % 16 < 8 ? 99 : shut],
      ...[s.bassTime * 0.55, Math.max(0, Math.min(1, (open - 1.2) / 3))],
      m.fresh,
    ];
  },
} satisfies Scene;
