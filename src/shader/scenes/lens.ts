// Lens: a black hole, plotted in ink. Nothing here is hidden behind it. Every
// ray is bent round it, so you see the far side of its disc above and below the
// shadow, and whatever drifts past behind is smeared into arcs: the stars, and
// the logo, which becomes four arcs of a ring and pops back whole on the other
// side. The side of the disc that turns towards us is the bright one.
// Kick: the shadow breathes and a hot spot runs one lap. Snare: the thin ring of
// light round the shadow flashes. Hats: grains fall in. A breakdown starves the
// disc until one star crosses behind, doubles and closes to a ring. The build
// feeds it and tips it edge-on. Before a drop we fall in. The drop is a jet.
import type { Scene } from "../scene";

export default {
  name: "Lens",
  common: `
    #define FROM vec3(own[0], own[1], own[2])
    #define ROLL own[3]
    #define OFF vec2(own[4], own[5])
    #define ZOOM own[6]
    #define FED own[7]
    #define JET own[8]
    #define GOES own[9]
    #define SPOTS own[10]
    #define STAR own[11]
    #define TINT uInk[int(own[12])]
    const float DEEP = 15.; // how far behind the hole the logo passes`,
  warp: `vec3 warp(vec2 uv, vec2 p) { return prev(uv) * .55; }`,
  draw: `
    // The disc at radius r: rings of dashes, each on its own orbit, so nothing
    // ever winds up. to is the way the light leaves.
    vec3 disc(vec3 at, vec3 rd) {
      float r = length(at.xz);
      if (r < 2.6 || r > 10.5) return vec3(0);
      float a = atan(at.z, at.x) / TAU + .5, ring = floor(r * 9.), f = fract(r * 9.);
      float turn_ = pow(3. / r, 1.5), at_ = fract(a - turn_ * SPOTS * .5 + rand(ring));
      float many = 5. + floor(18. * rand(ring + 3.)), dash = fract(at_ * many), no = floor(at_ * many);
      float level = spec(fract((r - 2.6) / 7.9) * .8 + .04), dice = rand(vec2(ring, no));
      float ink = smoothstep(.5, .25, abs(f - .5)) * step(dice, .35 + .55 * level) * smoothstep(0., .06, dash) * smoothstep(1., .6, dash);
      // Hats drop grains across the rings.
      float grain = step(.985 - .04 * highSlow, rand(vec2(ring, floor(at_ * 400.) + hats * 7.))) * hat;
      float thin = smoothstep(2.6, 3., r) * pow(3.2 / r, 1.7);
      vec3 c = mix(BONE, TINT, smoothstep(4., 9., r) * .75) * (ink * (.5 + 1.3 * level) + .1 + 2. * grain) * thin;
      // The kick's hot spot: one lap, drawn out behind it.
      float lap = kickAge * 1.6, behind = fract(lap - a);
      c += BONE * 5. * exp(-abs(r - 3.7) * 2.6) * exp(-behind * 9.) * smoothstep(0., .025, behind) * exp(-kickAge * 3.2) * (1. - calm);
      // Light from what comes at us is lifted, the rest sinks.
      float speed = sqrt(.5 / max(r - 1., .5)), along = dot(normalize(vec3(-at.z, 0, at.x)), -rd);
      float lift = sqrt(1. - 1.5 / r) * sqrt(1. - speed * speed) / (1. - speed * along);
      return c * pow(lift, 3.6) * 1.7;
    }
    // What stands behind it, by the direction a ray leaves in.
    vec3 plate(vec3 d) {
      vec3 c = vec3(0);
      for (int i = 0; i < 2; i++) {
        float n = i < 1 ? 34. : 90.;
        vec3 g = d * n, id = floor(g), dice = rand3(id + float(i) * 50.);
        float far = length(fract(g) - .2 - .6 * dice);
        c += BONE * smoothstep(.13, .0, far) * step(.965, dice.x) * (i < 1 ? 1.6 : .5) * (.35 + .65 * dice.y + 1.5 * hat * step(.8, dice.z));
      }
      return c;
    }
    vec4 draw(vec2 uv, vec2 p) {
      // It stands on one side of the picture and leans like the logo.
      // Four pictures share the samples, so the finest rings do not crawl.
      float turnNo = mod(floor(time * 60.), 4.);
      p += (vec2(mod(turnNo, 2.), floor(turnNo * .5)) - .5) * vec2(1, turnNo < 2. ? 1. : -1.) / res.y;
      vec2 q = turn(ROLL) * (p - OFF) / ZOOM;
      vec3 ro = FROM, fwd = normalize(-ro), side = normalize(cross(fwd, vec3(0, 1, 0))), up = cross(side, fwd);
      vec3 v = normalize(q.x * side + q.y * up + 1.75 * fwd), x = ro, c = vec3(0);
      vec3 turned = cross(x, v);
      float h2 = dot(turned, turned), near = 99., jet = 0., gone = 0., see = 1.;
      for (int i = 0; i < 84; i++) {
        float r = length(x);
        near = min(near, r);
        if (r < 1.02) { gone = 1.; break; }
        if (r > 17. && dot(x, v) > 0.) break;
        float dt = clamp((r - .85) * .13, .02, 1.6);
        // Light falls too: half as much again as Newton would have it.
        v += -1.5 * h2 * x / (r * r * r * r * r) * dt;
        vec3 next = x + v * dt;
        if (x.y * next.y < 0.) {
          vec3 at = mix(x, next, x.y / (x.y - next.y));
          vec3 lit = disc(at, normalize(v)) * FED;
          c += lit * see;
          // Ink is not quite clear.
          see *= 1. - .45 * smoothstep(2.6, 3., length(at.xz)) * smoothstep(10.5, 8., length(at.xz)) * min(FED, 1.);
        }
        if (JET > .001) {
          float wide = .1 + .035 * abs(x.y), knot = .5 + .5 * sin(abs(x.y) * 2.2 - beat * TAU);
          float far = length(x.xz) / wide;
          jet += exp(-far * far) * dt / wide * (.4 + .6 * knot) * smoothstep(.9, 1.6, abs(x.y));
        }
        x = next;
      }
      c += mix(BONE, vec3(.55, .75, 1.3), .7) * jet * JET * (1.1 + 1.4 * kick);
      // The photon ring: light that went once round before it got away.
      float ring = exp(-abs(near - 1.53) * mix(26., 60., calm)) * (1. - gone);
      c += BONE * ring * (.25 + 5. * snare * (1. - .6 * calm) + 1.2 * build);
      if (gone < .5) {
        vec3 d = normalize(v);
        c += plate(d) * see;
        // The logo hangs far behind, in its own light, and slides by.
        vec3 look = normalize(-FROM), right = normalize(cross(look, vec3(0, 1, 0))), over = cross(right, look);
        float to = dot(look * DEEP - x, look) / max(dot(v, look), .05);
        if (dot(v, look) > .05) {
          vec3 hit = x + v * to - look * DEEP;
          vec2 at = vec2(dot(hit, right), dot(hit, over));
          float size = logoFit(9.5, 6.) * (1. + .05 * kick);
          vec2 m = turn(-ROLL) * (at - vec2(GOES, GOES * .12)) / size;
          float d2 = logoFlat(m);
          if (GOES > -90.) {
            // Bright enough to come through the disc in front of it.
            float there = smoothstep(.012, -.012, d2) * (1. - .85 * calm);
            c = c * (1. - .75 * there) + logoPaint(m) * there * max(see, .6) * (.95 + .9 * kick);
          }
          // In a breakdown it is a single star.
          vec2 s = at - vec2(STAR, .25);
          c += BONE * (7. * exp(-dot(s, s) * 9.) + .5 * exp(-length(s) * 2.2)) * calm * see * step(abs(STAR), 60.);
        }
      }
      return vec4(c * .45, 0);
    }`,
  show: `
    vec3 show(vec2 uv, vec2 p) {
      vec3 c = prev(uv) + blur(uv) * (.32 + .3 * kick);
      // The drop leaves one long bright moment, not a strobe.
      return c * (1. + .5 * drop * exp(-dropAge * .25));
    }`,
  // How large the shadow looks from there.
  focus: ([x, y, z, , ox, oy, zoom]) => [
    ...([ox, oy] as const),
    (4.4 * zoom) / Math.max(1.5, Math.hypot(x, y, z)),
  ],
  each: ({ signal: s }, m) => {
    const dt = Math.min(0.1, Math.max(0, s.time - (m.t ?? s.time)));
    m.t = s.time;
    const ease = (key: string, to: number, ms: number) =>
      (m[key] =
        (m[key] ?? to) +
        (to - (m[key] ?? to)) * (1 - Math.exp((-dt * 1000) / ms)));
    const calm = s.quiet,
      loud = 1 - s.calm,
      shot = Math.floor(s.beat / 16),
      side = shot % 2 ? 1 : -1,
      rise = calm ? Math.min(1, s.build / s.calm) : 0;
    m.spots =
      (m.spots ?? 0) + dt * (0.5 + loud * (0.9 + 2 * s.bass) + 3 * rise);
    // Four views, four bars each; a build tips it from above to edge-on.
    const high = calm
      ? 1.25 - 1.17 * rise ** 1.5
      : [0.16, 0.5, 0.07, 0.26][shot % 4];
    const tilt = ease("tilt", high, s.dropAge < 1 ? 1 : calm ? 500 : 60);
    // The last eight beats fall towards it.
    // Seen through the logo its bright disc has to stay in the window.
    const window = s.grow > 0;
    const fall =
      (s.due < 8 ? (1 - Math.max(0, s.due) / 8) ** 2.2 : 0) *
      (window ? 0.35 : 1);
    const far = [12, 9.5, 8, 13][shot % 4] * (1 - 0.86 * fall);
    const away = s.dropAge < 16 ? 11 : ease("far", far, 90);
    const a = 0.6 * s.phraseIndex + 0.02 * s.beat;
    // It passes behind once in sixteen beats, on the bar, slowest in the middle.
    const at = ((s.beat % 16) / 16) * 2 - 1,
      goes = Math.sign(at) * Math.abs(at) ** 1.6 * 34 * side;
    return [
      Math.cos(a) * Math.cos(tilt) * away,
      Math.sin(tilt) * away,
      Math.sin(a) * Math.cos(tilt) * away,
      ease("roll", s.dropAge < 16 ? 0.28 : 0.28 * side, 90),
      ease("x", (s.dropAge < 16 ? 0.35 : 0.5 * side) * (1 - fall), 160),
      0.08 * (1 - fall),
      1 + 0.05 * s.kick * loud,
      ease(
        "fed",
        window ? 1.5 : calm ? 0.04 + 1.3 * rise ** 2 : 1.1 + 0.8 * s.drop,
        calm ? 700 : 60,
      ),
      calm ? 0 : s.drop > 0.02 ? Math.min(1, s.drop * 1.6) : 0,
      s.dropAge < 4 || calm ? -99 : goes,
      m.spots % 1000,
      calm ? (((s.beat % 64) / 64) * 2 - 1) * 14 : 99,
      (s.phraseIndex + s.drops) % 4,
    ];
  },
} satisfies Scene;
