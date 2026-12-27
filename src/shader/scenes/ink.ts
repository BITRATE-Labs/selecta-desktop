// Ink: a wheel of leaning bars is the ink, and the picture is what the music
// does to it. Each bar is a nozzle with its own pigment, fed by its own band. A
// downbeat lays the whole wheel down for a moment, and then it is carried away:
// the bath shears in lanes along the slant of the bars, the kick pushes it out
// from the wheel, the snare turns every lane round and the hats comb hairs out
// of it. Every four bars it drifts to another place, bleeding as it goes. In a
// breakdown the ink only rises, like smoke in water. The build draws it all
// back towards the wheel, and the drop bursts it.
import type { Scene } from "../scene";

/** Across, up and how large. */
const places = [
  [0, 0, 0.84],
  [0.95, 0.25, 0.6],
  [0, -0.1, 0.78],
  [-0.95, -0.25, 0.6],
];

export default {
  name: "Ink",
  simSize: [320, 180],
  steeps: true,
  common: `
    #define AT vec2(own[3], own[4])
    #define BIG own[5]
    #define STAMP_ own[0]
    #define PULL own[1]
    #define SPREAD own[2]
    // Along the slant, and across it.
    const vec2 ALONG = vec2(.2756, .9613), ACROSS = vec2(.9613, -.2756);
    float mark(vec2 p) { return wheelFlat(turn(-.12 * beat * PI / 4.) * (p - AT) / BIG) * BIG; }`,
  // The bath: xy is how far the ink moves in one step.
  sim: `
    vec4 sim(vec2 uv, vec2 p) {
      vec2 px = 1. / res, v = simAt(uv).xy;
      v = simAt(toUv(p - v)).xy;
      vec2 l = simAt(uv - vec2(px.x, 0)).xy, r = simAt(uv + vec2(px.x, 0)).xy,
           d = simAt(uv - vec2(0, px.y)).xy, u = simAt(uv + vec2(0, px.y)).xy,
           a = simAt(uv + px).xy, b = simAt(uv - px).xy,
           c = simAt(uv + px * vec2(1, -1)).xy, e = simAt(uv + px * vec2(-1, 1)).xy;
      // Squeeze out pile-ups, keep the swirl.
      vec2 squash = vec2(r.x + l.x - 2. * v.x + (a.y + b.y - c.y - e.y) * .25,
                         u.y + d.y - 2. * v.y + (a.x + b.x - c.x - e.x) * .25);
      v = mix(v, (l + r + d + u) * .25, .06) + .16 * squash;
      v *= mix(.955, .975, calm);
      float loud = 1. - calm, way = mod(snares, 2.) * 2. - 1.;
      // Lanes that slide past each other along the slant. A snare turns them.
      float s = dot(p, ACROSS) * 1.7 + 1.1 * snoise(vec3(p * .8, bassTime * .15)), lane = floor(s), f = fract(s) - .5;
      v += ALONG * way * (mod(lane, 2.) * 2. - 1.) * smoothstep(.5, .1, abs(f)) * (.0004 + .0022 * mid + .006 * snare) * loud;
      v += curl(p * 1.5, midTime * .15) * (.00016 + .0005 * mid) * mix(1., .35, calm);
      // The kick pushes out from the mark, hardest at its edges.
      vec2 e_ = vec2(.02, 0);
      float m = mark(p);
      vec2 out_ = vec2(mark(p + e_.xy) - m, mark(p + e_.yx) - m) / e_.x;
      v += out_ * exp(-max(m, 0.) * 5.) * kick * kick * .0075 * loud;
      // Quiet ink rises and curls over.
      v += (vec2(0, .0006) + ACROSS * .0003 * snoise(vec2(p.y * 1.7 - time * .2, 3.))) * calm * (1. - PULL);
      // The build draws everything home, turning as it goes.
      vec2 home_ = AT - p;
      v += (home_ * .0016 + vec2(-home_.y, home_.x) * .0024) * PULL;
      v += (p - AT) / (length(p - AT) + .2) * SPREAD * .012;
      return vec4(clamp(v, -.06, .06), 0, 1);
    }`,
  warp: `
    vec3 warp(vec2 uv, vec2 p) {
      // The flow is coarse: read it soft, or its cells show as ribs.
      vec2 q = .75 / vec2(320, 180);
      vec2 v = (simAt(uv + q).xy + simAt(uv - q).xy + simAt(uv + q * vec2(1, -1)).xy + simAt(uv - q * vec2(1, -1)).xy) * .25;
      vec2 at = toUv((p - v - AT) * (1. - .0035 * (1. - calm)) + AT), px = 1.2 / res;
      vec3 c = prev(at), near_ = (prev(at + vec2(px.x, 0)) + prev(at - vec2(px.x, 0)) + prev(at + vec2(0, px.y)) + prev(at - vec2(0, px.y))) * .25;
      // Ink holds its edge: a little sharper each time it is moved.
      c = max(c + (c - near_) * .2, 0.);
      return max(min(c, near_ * 2.5 + .02) * mix(.991, .994, calm) - .0012, 0.);
    }`,
  draw: `
    vec4 draw(vec2 uv, vec2 p) {
      float d = mark(p);
      if (d > .1) return vec4(0);
      vec3 ink = barColor(wheelBar);
      float piece = wheelBar, inside = smoothstep(.03, -.03, d);
      // Each piece has a band: the first bleeds on the bass, the last on hats.
      float open = piece < .5 ? .5 * bass * bass + kick : piece < 1.5 ? mid * mid * .7 + kick * .6 : piece < 2.5 ? snare + .3 * mid * mid : hat * .8 + .4 * high;
      // Threads, not floods: it leaves through a few openings, never in rows.
      vec2 q = p - AT;
      float slot = smoothstep(.1, .75, snoise(vec3(dot(q, ALONG) * 3. + piece * 9., dot(q, ACROSS) * 2., bassTime * .4)));
      float feed = inside * slot * open * .3 * (1. - calm);
      // In the quiet only the outline smokes.
      float rim = smoothstep(.012, .002, abs(d));
      feed += rim * calm * (.05 + .16 * past(fract(dot(q, ACROSS) + .5), .02)) * (.4 + .6 * snoise(vec2(q.x * 6., time * .5)));
      // Laid down whole, for the instant of the downbeat.
      feed = max(feed, smoothstep(.004, -.004, d) * STAMP_);
      return vec4(ink * max(feed, 0.) * 1.15, min(feed, .9));
    }`,
  show: `
    vec3 show(vec2 uv, vec2 p) {
      vec3 c = prev(uv);
      vec2 px = 3. / res;
      float x = luma(prev(uv + vec2(px.x, 0))) - luma(prev(uv - vec2(px.x, 0))), y = luma(prev(uv + vec2(0, px.y))) - luma(prev(uv - vec2(0, px.y)));
      // Cut paper, not cloth: flat colour with a hard edge and one thin light.
      float top = max(c.r, max(c.g, c.b)), there = smoothstep(.05, .085, top);
      float edge = smoothstep(.1, .3, dot(vec2(x, y), vec2(.5, -.86)));
      vec3 flat_ = c / max(top, 1e-3) * (top > .3 ? .85 : top > .14 ? .5 : .26);
      c = mix(uInk[0] * .035, flat_, there);
      c += mix(uInk[2], BONE, .4) * edge * there * (.35 + .6 * kick);
      // Fresh damage from the snare splits it along the slant.
      c *= .8 + .7 * kick + .35 * snare;
      return c + blur(uv) * (.12 + .25 * kick);
    }`,
  focus: ([, , , x, y, big]) => [x, y, 0.45 * big],
  each: ({ signal: s }, mem) => {
    const rise = s.quiet ? Math.min(1, s.build / s.calm) : 0,
      landed = s.dropAge < 0.4;
    // It is carried from place to place, never set down.
    const dt = Math.min(0.1, Math.max(0, s.time - (mem.t ?? s.time)));
    mem.t = s.time;
    const to =
      s.dropAge < 16 || s.quiet
        ? places[0]
        : places[Math.floor(s.beat / 16) % 4];
    const at = to.map(
      (v, i) =>
        (mem["p" + i] = v + ((mem["p" + i] ?? v) - v) * Math.exp(-dt / 0.7)),
    );
    return [
      landed ? 1 : !s.quiet && s.beat % 4 < 0.14 ? 0.95 : 0,
      rise ** 1.5,
      s.dropAge > 0.4 && s.dropAge < 3 ? Math.exp(-s.dropAge * 1.2) : 0,
      ...at,
    ];
  },
} satisfies Scene;
