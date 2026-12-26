// Molten metal that folds into itself, black and bone, with one colour of the
// logo in its cracks. The picture buffer holds liquid, not light: red and blue
// are pigment phase, green the wet heat a hit leaves behind. The show pass cuts
// the pigment into ropes, piles them on a big slow body and lights the lot, so
// edges stay sharp however long it is stirred.
// Kick: punches a ring, square, star or the logo's outline in, and a swell runs
// out from it. Snare: tears the picture open on black, along the logo's slant
// or across it, then it pours shut. Bass: thickness and bulge. Mids stir. Hats
// run a glint along the ridges.
// Every four bars is another picture: whirlpool, one giant fold, a pour, or the
// logo pressed up from below, so the ropes run round it. A build winds up a
// star, one ring closes on it, the drop fires it. Only then is it symmetrical.
import type { Scene } from "../scene";

const WHIRL = 0,
  FOLD = 1,
  POUR = 2,
  LOGO = 4,
  STAR = 5;
// Three orders for the four parts of a phrase.
const parts = [
  [LOGO, FOLD, POUR, WHIRL],
  [WHIRL, POUR, LOGO, FOLD],
  [POUR, FOLD, LOGO, WHIRL],
];

export default {
  name: "Liquid",
  simSize: [384, 216],
  common: `
    const float WHIRL = 0., FOLD = 1., POUR = 2., LOGO = 4., STAR = 5.;
    #define risen own[0]
    #define look own[1]
    #define part own[2]
    #define dark own[3]
    #define origin vec2(own[4], own[5])
    #define reach own[6]
    #define form own[7]
    #define points own[8]
    #define grain own[9]
    #define sweep own[10]
    #define wind own[11]
    #define wasPart own[12]
    #define turned_ own[13]
    #define loud (1. - calm)
    // Pigment is signed: red above zero, blue below, where half floats are fine
    // enough for smooth slopes. Stored small so that bloom only sees heat.
    const float T = .1;
    float pig(vec3 c) { return (c.r - c.b) / T; }
    // The logo lies off to one side and runs out of the picture.
    const vec2 LIES = vec2(.5, -.1);
    vec3 markPaint(vec2 p) { float size = logoFit(2.25, 1.02); vec2 q = (p - LIES) / size; logoFlat(q); return logoPaint(q); }
    float mark(vec2 p) { float size = logoFit(2.25, 1.02); return logoFlat((p - LIES) / size) * size; }
    const vec2 EYE_ = vec2(-.62, .2); // where the whirlpool turns
    float front() { return .08 + 2.8 * (1. - exp(-kickAge * 3.4)); }
    // Distance from the kick in the shape it has this time.
    float punch(vec2 q) {
      if (form < 1.) return length(q);
      if (form < 2.) { q = abs(turn(kicks) * q); return max(q.x, q.y); }
      if (form < 3.) return length(q) * (1. + .3 * sin(atan(q.y, q.x) * 5. + kicks));
      { float size = logoFit(.75, .45); return max(logoFlat(q / size) * size + .12, 0.); }
    }
    // Rings bent into a star. twist winds its arms into a spiral.
    float star(vec2 p, float n, float twist, float a) {
      float r = length(p);
      return 4.2 * r * (1. + .3 * sin(atan(p.y, p.x) * n + a + twist * log(r + .05)));
    }
    // The snare tears along a line. It opens in two frames, holds, pours shut.
    vec2 bladeDir() { float a = mod(snares, 2.) < 1. ? 1.2915 : -.2793; return vec2(cos(a), sin(a)); }
    float bladeAt(vec2 p) {
      vec2 d = bladeDir();
      return dot(p, vec2(-d.y, d.x)) - (rand(snares + 40.) - .5) * .9;
    }
    float gape() { return smoothstep(-.01, .03, snareAge) * (1. - smoothstep(.09, .3, snareAge)) * loud; }`,
  sim: `
    vec4 sim(vec2 uv, vec2 p) {
      vec2 px = 1. / res;
      vec2 v = simAt(uv).xy;
      v = simAt(toUv(p - v)).xy;
      vec2 l = simAt(uv - vec2(px.x, 0)).xy, r = simAt(uv + vec2(px.x, 0)).xy,
           d = simAt(uv - vec2(0, px.y)).xy, u = simAt(uv + vec2(0, px.y)).xy,
           a = simAt(uv + px).xy, b = simAt(uv - px).xy,
           c = simAt(uv + px * vec2(1, -1)).xy, e = simAt(uv + px * vec2(-1, 1)).xy;
      // Squeeze out pile-ups, keep the swirl.
      vec2 squash = vec2(r.x + l.x - 2. * v.x + (a.y + b.y - c.y - e.y) * .25,
                         u.y + d.y - 2. * v.y + (a.x + b.x - c.x - e.x) * .25);
      v = mix(v, (l + r + d + u) * .25, .08) + .16 * squash;
      v *= mix(.95, .985, calm);
      // Whirlpools that wander. Every snare turns them round.
      float way = mod(snares, 2.) * 2. - 1.;
      for (int i = 0; i < 5; i++) {
        float k = float(i);
        vec2 q = p - vec2(1.35, .75) * sin(vec2(.31, .23) * (time * .35 + midTime * .5) * (1. + k * .23) + k * vec2(2.1, 3.7));
        float side = mod(k, 2.) * 2. - 1.;
        v += vec2(-q.y, q.x) * side * mix(way, 1., calm) / (dot(q, q) * 9. + .12)
             * mix(.0002 + .0016 * mid, .00006, calm);
      }
      v += curl(p * 1.7, time * .1) * .00025 * mid * loud;
      vec2 q = p - origin;
      float R = length(q);
      v += q / (R + .1) * exp(-pow((punch(q) - front()) / .22, 2.)) * exp(-kickAge * 7.) * mix(.012, .001, calm);
      // Where the tear shuts, the two sides splash back.
      float s1 = bladeAt(p);
      vec2 across = vec2(-bladeDir().y, bladeDir().x) * sign(s1);
      v += across * exp(-abs(s1) * 5.) * smoothstep(.24, .28, snareAge) * smoothstep(.36, .3, snareAge) * .006 * loud;
      float rr = length(p);
      vec2 w = p - EYE_;
      if (part == WHIRL) v += (vec2(-w.y, w.x) * .0022 - w * .0004) * loud / (length(w) + .2);
      if (part == FOLD) v += vec2(.94, .34) * (.0003 + .0011 * bass) * loud;
      if (part == POUR) v.y -= (.0006 + .0016 * bass) * loud;
      // Quiet parts turn as one slow spiral.
      v += (vec2(-w.y, w.x) * .0007 - w * .00012) * calm / (dot(w, w) * 2. + .3);
      v += p / (rr + .15) * exp(-dropAge * 2.) * step(.001, drop) * .02;
      return vec4(clamp(v, -.07, .07), 0, 1);
    }`,
  warp: `
    vec3 warp(vec2 uv, vec2 p) {
      vec2 v = simAt(uv).xy, px = 1.5 / res;
      bool burst = part == STAR;
      // With the music on, everything also rushes at the viewer.
      vec2 at = toUv((p - v) * (1. - (.002 + .022 * kick + (burst ? .006 : 0.)) * loud));
      vec3 c = prev(at);
      // A little surface tension: rounds off what stirring roughens.
      c = mix(c, (prev(at + vec2(px.x, 0)) + prev(at - vec2(px.x, 0)) + prev(at + vec2(0, px.y)) + prev(at - vec2(0, px.y))) * .25, .35);
      // Fresh pigment wells up so the folds never run out. A pour is fed from the top.
      float t = pig(c), r = length(p), well = 1.6 * snoise(vec3(p * (part == POUR ? vec2(1.5, .12) : vec2(.7)), time * .07));
      t = mix(t, well, mix(.012, .006, calm) + (part == POUR ? .06 * smoothstep(.6, 1., p.y) : 0.));
      // Round the logo it runs along the bars.
      if (risen > .01) { float d = mark(p); t = mix(t, 5. * d - bassTime * .5, .14 * risen * exp(-abs(d) * 5.)); }
      // A kick drops fresh rings in.
      float R = punch(p - origin), size = reach * step(kickAge, .07) * loud * (burst ? 0. : 1.);
      t = mix(t, rand(kicks) * 2. - 2. + 3.2 * R / max(size, .3), smoothstep(size, size * .8, R) * .5 * step(.01, size));
      // A build winds all of it into a spiral star.
      t = mix(t, star(p - EYE_ * (1. - wind), 5., 2. + 7. * wind, time * 2. + wind * 16.) - 3. - wind * 5., .1 * smoothstep(.15, .6, wind) * step(dark, .5));
      // The drop lets it go, and every hit after it fires another from the middle.
      if (burst) {
        float age = min(kickAge, snareAge), edge = dropAge < .4 ? 9. : age * 9.;
        t = mix(t, star(p, points, 1.2 * sin(kicks * 2.), rand(kicks + snares) * TAU) - 3. - 1.6 * mod(kicks + snares, 3.),
                .5 * smoothstep(edge, edge - .3, r) * step(age, .3));
      }
      c.g = max(c.g * mix(.86, .97, calm) - .002, 0.);
      // Noise of one half-float step, or rounding carves terraces in the folds.
      t *= 1. + (rand3(vec3(gl_FragCoord.xy, fract(time) * 977.)).x - .5) / 2048.;
      return vec3(max(t, 0.) * T, c.g, max(-t, 0.) * T);
    }`,
  draw: `
    vec4 draw(vec2 uv, vec2 p) {
      float R = punch(p - origin);
      return vec4(0, exp(-pow((R - front()) / .12, 2.)) * exp(-kickAge * 7.) * .22 * loud, 0, 0);
    }`,
  show: `
    float bands, flip;
    float pigment(vec2 uv) { return pig(prev(uv)) * bands + flip; }
    // Height of the wet surface: pigment cut into round ropes. Folds under
    // about four pixels melt together instead of shimmering.
    float rope(float t, float fine) {
      float w = .5 + .5 * cos(TAU * t);
      w = pow(w, mix(1.7, .6, clamp(bass * 1.2 + wind, 0., 1.)));
      w = mix(w, .4, smoothstep(.1, .25, fine));
      // Highs cut shivering grooves along the ropes.
      return w * (1. - high * high * .5 * smoothstep(.034, .012, fine) * (.5 + .5 * cos(TAU * t * 7. + highTime * 7.)));
    }
    // One colour of the logo a phrase, or the acid seam, and nothing else that
    // is not black, steel or bone.
    vec3 third() { return look < 1. ? ACID : look < 2. ? uInk[2] : look < 3. ? ALARM : uInk[3] * 1.2; }
    vec3 metal(float t) {
      float which = rand(t * 10. + 500.);
      if (which < .45) return third();
      if (which < .75) return uInk[int(mod(look + 1., 4.))] * .3 + .015;
      return BONE;
    }
    // The big shape the ropes lie on: above zero is liquid, below is black.
    float bodyOf(vec2 p, float kind) {
      float b = 1., r = length(p);
      if (kind == WHIRL) { p -= EYE_ * (1. - wind); r = length(p); }
      if (kind == WHIRL) b = .15 + .8 * sin(atan(p.y, p.x) * 2. + 3.2 * log(r + .02) - midTime * 1.2) - .5 * smoothstep(.34, .1, r);
      else if (kind == FOLD) {
        vec2 q = turn(-.35) * p;
        b = 1. - abs(q.y - .38 * sin(q.x * 1.5 - bassTime * .8)) / (.55 + .25 * bass);
      } else if (kind == POUR) b = .1 + 1.1 * snoise(vec2(p.x * 1.15 + .25 * sin(p.y * 1.3 + time * .6), p.y * .13 + time * .12)) + .3 * p.y;
      else if (kind == STAR) b = 14. * r - .7;
      else if (kind == LOGO) b = mix(.1 + .8 * snoise(vec3(p * .8, time * .2)) + .5 * r, .5, risen);
      // A build closes a black eye.
      if (kind == WHIRL && wind > .02) b = min(b + 2. * wind, 5. * (r - mix(.3, .04, wind)));
      return mix(b, .25 + .9 * snoise(vec3(p * .55, time * .12)), calm * step(wind, .15) * (kind == WHIRL ? .3 : 1.));
    }
    // One picture flows into the next.
    float body(vec2 p) {
      float b = bodyOf(p, part);
      return turned_ < 1. ? mix(bodyOf(p, wasPart), b, turned_) : b;
    }
    vec3 room(vec3 d, vec3 tint) {
      float a = d.x * .7 + d.y * .7;
      float strip = max(abs(a - .5) - .02, 0.);
      vec3 c = mix(vec3(1, .97, .92), tint * 1.5, .55) * 2.6 * smoothstep(.08, 0., strip) + tint * 2. * exp(-strip * 11.);
      c += tint * 2.2 * smoothstep(.3, 0., abs(a + .45) - .1);
      return c;
    }
    vec3 liquid(vec2 p) {
      vec2 e = vec2(.03, 0);
      float b = body(p), over = min(b, .6);
      vec2 lean = vec2(min(body(p + e.xy), .6) - over, min(body(p + e.yx), .6) - over) / e.x;
      // The logo pushes up from below: a plateau with sloping banks.
      float up_ = 0.;
      if (risen > .01) {
        float d = mark(p);
        up_ = smoothstep(.02, -.03, d) * risen;
        float bank = exp(-pow((d + .005) / .035, 2.)) * risen;
        lean -= normalize(vec2(mark(p + vec2(.006, 0)) - d, mark(p + vec2(0, .006)) - d) + 1e-6) * bank * 9.;
      }
      // The kick's swell bends everything it passes under. Held bass bulges it.
      vec2 q = p - origin;
      float R = length(q), x = (punch(q) - front()) / .2, swell = exp(-x * x) * exp(-kickAge * 4.) * mix(1., .3, calm);
      vec2 push = q / (R + .01) * x * swell;
      p -= push * .2;
      p += .035 * bass * loud * sin(p.yx * 5. + vec2(0, 2)) * sin(bassTime * 5.);
      // Hats shiver the skin.
      p += .005 * hat * loud * sin(p.yx * vec2(38, 31) + hats * 2.);
      vec2 uv = toUv(p);
      float wide = max(res.y / 200., 1.5); // slopes over a few pixels, smooth at any size
      e = wide / res;
      float t = pigment(uv), east = pigment(uv + vec2(e.x, 0)), west = pigment(uv - vec2(e.x, 0)),
            north = pigment(uv + vec2(0, e.y)), south = pigment(uv - vec2(0, e.y));
      float fine = length(vec2(east - west, north - south)) / (2. * wide), h = rope(t, fine);
      vec2 g = vec2(rope(east, fine) - rope(west, fine), rope(north, fine) - rope(south, fine)) * res.y / (4. * wide);
      vec3 n = normalize(vec3(-g * .11 + push * 1.6 - lean * .28 + simAt(uv).xy * 9. * loud, 1));
      vec3 tint = metal(floor(t + .5) * 1.7);
      // On top of it the ropes are pressed flat and bright.
      h = mix(h, .55 + .45 * h, up_ * .75);
      if (up_ > .01) tint = mix(tint, markPaint(p) * 1.3, up_ * .85);
      vec3 c = tint * h * h * (.03 * loud + .5 * pow(max(dot(n, normalize(vec3(-.4, .6, .7))), 0.), 5.));
      c += room(reflect(vec3(0, 0, -1), n), tint) * smoothstep(.02, .4, h) * (.7 + 1.2 * high) * mix(1., .5, calm);
      float heat = prev(uv).g + blur(uv).g * .25;
      vec3 lava = metal(floor(t) * 1.7 + .85);
      // Glows hardest where a rope meets the crack beside it.
      c += (lava * 1.6 + .2 * heat * heat) * heat * (4. * h * (1. - h) + .04);
      // A hat runs one hard glint along the ridges, from either side in turn.
      float run = (p.x + .4 * p.y) * (mod(hats, 2.) * 2. - 1.) + 1.6 - sweep * 26.;
      c += vec3(5) * smoothstep(.45, .1, abs(run)) * smoothstep(.6, .9, h) * smoothstep(.003, .012, fine * res.y / 1080.) * smoothstep(.13, .06, sweep) * loud;
      // A snare whitens every ridge for a few frames.
      c += (vec3(1.1) + third()) * h * h * 1.5 * exp(-snareAge * 20.) * loud;
      float lit = .4 + 1.2 * kick * loud + 1.1 * snare * loud + .25 * calm + 2. * wind;
      // Nothing dips in the first bar of a drop.
      lit = max(lit, 1.1 * step(.001, drop) * smoothstep(6., 3., dropAge));
      float wet = smoothstep(0., .14, b + .2 * (h - .5) + .5 * swell);
      c = c * lit + tint * h * swell * .7 * loud;
      // Below the big shape the same metal runs on, deeper down and in the
      // light of the third colour. Black is kept for the tear.
      vec3 deep = mix(BONE * .14, third() * (look < 1. ? .5 : .85), smoothstep(.55, .95, h)) * (.05 + .5 * h * h) * (.35 + .4 * bassSlow + .6 * kick * loud) + c * .22;
      return mix(deep * (1. - .8 * risen), c * mix(1., mix(.3, 1.25, up_), risen), wet);
    }
    vec3 show(vec2 uv, vec2 p) {
      // Each bar has its own grain, from slugs that fill half the frame to threads.
      bands = grain * (1. + calm) + wind;
      // Every snare shoves the ridges towards the cracks.
      flip = .18 * exp(-snareAge * 6.) * step(calm, .5);
      // The top of a build turns inside out on half beats, then quarters.
      flip += .5 * step(.55, wind) * step(.5, fract(beat * (wind > .8 ? 2. : 1.)));
      p *= 1. - .07 * kick * loud;
      vec2 seen = p, d = bladeDir(), up = vec2(-d.y, d.x);
      float s1 = bladeAt(p), along = dot(p, d), open = gape(), gap;
      gap = .24 * open * (1. + .55 * snoise(vec2(along * 1.7, snares)) + .3 * pow(abs(snoise(vec2(along * 4., snares))), 2.));
      float lip = abs(s1) - gap;
      p -= sign(s1) * (up * gap + .22 * open * d);
      vec3 c = liquid(p), hot = third();
      if (gap > .002) {
        // White-hot where it tore, black inside.
        c += (vec3(1.2) + 2. * hot) * smoothstep(.022, 0., lip) * open * open;
        if (lip < 0.) {
          c = hot * .7 * exp(lip * 110.) * open;
          {
            // Strings of it still hold the halves together, thinnest in the middle.
            float u = along * 2.6 + lip * 3. * sin(along * 3. + snares), k = floor(u);
            vec2 dice = rand2(vec2(k, snares + 9.));
            float mid = 1. - abs(lip) / gap, x = abs(fract(u) - .3 - .4 * dice.x) / 2.6;
            float thick = (.004 + .09 * pow(mid, 5.) + .022 * smoothstep(.12, 0., abs(mid - .4 * dice.x)) * open) * step(.5, dice.y);
            c += (vec3(2) * smoothstep(.5, .1, abs(x / thick - .3)) + hot * .7) * step(x, thick);
          }
        }
      }
      c *= 1. + 1.6 * step(.001, drop) * exp(-dropAge * .4) * step(fract(beat * 2.), .4);
      // The last beat before the drop: one thread of light closes round it.
      if (dark > 0.) {
        float a = atan(seen.y, seen.x), r = length(seen) - 1.7 * (1. - dark) - .12 * wave(abs(a) / PI) * (1.2 - dark);
        c = c * (1. - .35 * dark * step(0., r)) + (vec3(1.6) * smoothstep(.007, 0., abs(r)) + third() * glow(r, .012)) * (.7 + 2. * snare);
      }
      return c;
    }`,
  focus: () => [-0.62, 0.2, 0.3],
  each: ({ signal: s }, mem) => {
    const ease = (key: string, to: number, by: number) =>
      (mem[key] = (mem[key] ?? 0) + (to - (mem[key] ?? 0)) * by);
    const dice = (n: number) => Math.abs(Math.sin(n * 91.7 + 3.1) * 4375.5) % 1;
    // Colours and the order of parts change with each phrase and each drop.
    mem.look ??= s.phraseIndex + 3 * s.drops;
    const turned = s.phrase < (mem.phrase ?? 0) - 0.5,
      dropped = s.drops !== (mem.drops ?? s.drops);
    if ((turned || dropped) && s.beat - (mem.since ?? -99) > 8) {
      mem.look++;
      mem.since = s.beat;
    }
    mem.phrase = s.phrase;
    mem.drops = s.drops;
    const bar = Math.floor(s.phrase * 16 + 0.02) % 16;
    const star = s.drop > 0 && s.dropAge < 16;
    // A breakdown is the spiral and the fold in turn.
    const part = star
      ? STAR
      : s.build > 0.4
        ? WHIRL
        : s.quiet
          ? [WHIRL, FOLD][(bar >> 2) % 2]
          : parts[mem.look % 3][bar >> 2];
    // A kick lands somewhere that suits the picture; the first of a bar is huge.
    if (s.kicks !== mem.kicks) {
      const n = (mem.kicks = s.kicks),
        first = bar !== mem.kickBar;
      mem.kickBar = bar;
      mem.reach = first ? 1.2 : 0.25 + 0.45 * dice(n);
      mem.form = Math.floor(dice(n + 0.4) * 3);
      const side = n % 2 ? 1 : -1;
      [mem.x, mem.y] =
        part === STAR
          ? [0, 0]
          : part === LOGO || first
            ? [0.5, -0.1]
            : [side * (0.4 + 0.7 * dice(n + 0.1)), dice(n + 0.2) - 0.5];
      if (part === LOGO) [mem.form, mem.reach] = [3, first ? 1.4 : 0.9];
    }
    // Four beats from one picture, and one grain, to the next.
    const dt = Math.min(1, Math.max(0, s.beat - (mem.beat ?? s.beat - 9)));
    mem.beat = s.beat;
    if (part !== mem.part) {
      [mem.wasPart, mem.turned] = [mem.part ?? part, star ? 1 : 0];
      mem.part = part;
    }
    mem.turned = Math.min(1, (mem.turned ?? 1) + dt / 4);
    if (s.hats !== mem.hats) [mem.hats, mem.hatAt] = [s.hats, s.time];
    // The last beat before a drop.
    mem.dark = s.due < 1.05 && !star ? Math.min(1, (mem.dark ?? 0) + 0.05) : 0;
    const logo = !s.quiet && (star ? s.dropAge >= 8 : part === LOGO);
    ease("up", logo ? 1 : 0, logo ? 0.16 : 0.3);
    return [
      mem.up,
      mem.look % 4,
      part,
      mem.dark,
      mem.x ?? 0,
      mem.y ?? 0,
      mem.reach ?? 0.5,
      mem.form ?? 0,
      [6, 8, 5, 12, 4, 7][s.snares % 6],
      ease("grain", star ? 1 : [0.45, 0.7, 1.1, 0.8][bar % 4], dt / 3),
      s.time - (mem.hatAt ?? -9),
      // Slow at first, then very fast.
      s.build ** 2.5,
      mem.wasPart ?? part,
      mem.turned ** 2 * (3 - 2 * mem.turned),
    ];
  },
} satisfies Scene;
