// Molten colour that folds into itself. The picture buffer holds liquid, not
// light: red and blue are pigment phase, green the wet heat a hit leaves behind.
// The show pass cuts the pigment into ropes, piles them on a big slow body and
// lights the lot as wet metal, so edges stay sharp however long it is stirred.
// Kick: punches a ring, square, star or the logo's outline in, and a swell runs
// out from it. Snare: tears the picture open on black, then it pours shut.
// Bass: thickness and bulge. Mids stir. Hats run a glint along the ridges.
// Every four bars is another picture: whirlpool, one giant fold, a pour, a
// face whose eyes are the kicks and whose jaw is the snare, or the logo in a
// black moat. A build winds up a star, one beat goes black, the drop fires it.
import type { Scene } from "../scene";

const WHIRL = 0,
  FOLD = 1,
  POUR = 2,
  FACE = 3,
  LOGO = 4,
  STAR = 5;
// Three orders for the four parts of a phrase.
const parts = [
  [LOGO, FOLD, POUR, FACE],
  [WHIRL, FACE, LOGO, FOLD],
  [POUR, FACE, LOGO, WHIRL],
];

export default {
  name: "Liquid",
  simSize: [384, 216],
  common: `
    const float WHIRL = 0., FOLD = 1., POUR = 2., FACE = 3., LOGO = 4., STAR = 5.;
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
    #define loud (1. - calm)
    // Pigment is signed: red above zero, blue below, where half floats are fine
    // enough for smooth slopes. Stored small so that bloom only sees heat.
    const float T = .1;
    float pig(vec3 c) { return (c.r - c.b) / T; }
    float mark(vec2 p, float size) { return logoSdf(vec3(p / size, 0)) * size; }
    float front() { return .08 + 2.8 * (1. - exp(-kickAge * 3.4)); }
    // Distance from the kick in the shape it has this time.
    float punch(vec2 q) {
      if (form < 1.) return length(q);
      if (form < 2.) { q = abs(turn(kicks) * q); return max(q.x, q.y); }
      if (form < 3.) return length(q) * (1. + .3 * sin(atan(q.y, q.x) * 5. + kicks));
      if (form < 4.) return max(mark(q, .3) + .12, 0.);
      // Round a glaring eye.
      return length(turn(-.42) * q * vec2(.7, 1.7));
    }
    // Rings bent into a star. twist winds its arms into a spiral.
    float star(vec2 p, float n, float twist, float a) {
      float r = length(p);
      return 4.2 * r * (1. + .3 * sin(atan(p.y, p.x) * n + a + twist * log(r + .05)));
    }
    // The snare tears along a line. It opens in two frames, holds, pours shut.
    vec2 bladeDir() { float a = part == FACE ? 0. : rand(snares + 90.) * PI; return vec2(cos(a), sin(a)); }
    float bladeAt(vec2 p) {
      if (part == FACE) return p.y + .42 - .42 * p.x * p.x;
      vec2 d = bladeDir();
      return dot(p, vec2(-d.y, d.x)) - (rand(snares + 40.) - .5) * .6;
    }
    float gape() { return smoothstep(-.01, .03, snareAge) * (1. - smoothstep(.09, .3, snareAge)) * loud
      // In the quiet the grin opens by itself, slowly.
      + (part == FACE ? .55 * calm * smoothstep(.1, .9, sin(beat * PI / 8.)) : 0.); }`,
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
      if (part == WHIRL) v += (vec2(-p.y, p.x) * .0022 - p * .0004) * loud / (rr + .2);
      if (part == FOLD) v += vec2(.94, .34) * (.0003 + .0011 * bass) * loud;
      if (part == POUR) v.y -= (.0006 + .0016 * bass) * loud;
      // Quiet parts turn as one slow spiral.
      v += (vec2(-p.y, p.x) * .0007 - p * .00012) * calm / (rr * rr * 2. + .3);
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
      if (risen > .01) { float d = mark(p, .42); t = mix(t, 3.5 * d - bassTime * .5, .12 * risen * exp(-max(d, 0.) * 2.)); }
      // A kick drops fresh rings in.
      float R = punch(p - origin), size = reach * step(kickAge, .07) * loud * (burst ? 0. : 1.);
      t = mix(t, rand(kicks) * 2. - 2. + 3.2 * R / max(size, .3), smoothstep(size, size * .8, R) * .5 * step(.01, size));
      // A build winds all of it into a spiral star.
      t = mix(t, star(p, 5., 2. + 7. * wind, time * 2. + wind * 16.) - 3. - wind * 5., .1 * smoothstep(.15, .6, wind) * step(dark, .5));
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
      return w * (1. - high * high * .5 * smoothstep(.034, .012, fine) * (.5 + .5 * cos(TAU * t * 7. + highTime * 30.)));
    }
    // Two metals that fight, and a hot third that cuts across them.
    vec3 third() { return hex(look < 1. ? 0xff18a0 : look < 2. ? 0x18ffe0 : look < 3. ? 0xa8ff00 : 0x20c8ff); }
    vec3 metal(float t) {
      float s = sin(t * 2.3);
      // Halfway between opposite hues is mud, so those two switch.
      s = look < 2. ? step(0., s) : smoothstep(-.4, .4, s);
      if (rand(t * 10. + 500.) > .88) return third();
      if (look < 1.) return mix(hex(0x00d070), hex(0xff4a10), s);
      if (look < 2.) return mix(hex(0x0a38ff), hex(0xff0f60), s);
      if (look < 3.) return mix(hex(0xe8eef8), hex(0x58606c), s);
      return mix(hex(0xff1206), hex(0xffa408), s);
    }
    // The big shape the ropes lie on: above zero is liquid, below is black.
    float body(vec2 p) {
      float b = 1., r = length(p);
      if (part == WHIRL) b = .15 + .8 * sin(atan(p.y, p.x) * 2. + 3.2 * log(r + .02) - midTime * 1.2) - .5 * smoothstep(.34, .1, r);
      else if (part == FOLD) {
        vec2 q = turn(-.35) * p;
        b = 1. - abs(q.y - .38 * sin(q.x * 1.5 - bassTime * .8)) / (.55 + .25 * bass);
      } else if (part == POUR) b = .1 + 1.1 * snoise(vec2(p.x * 1.15 + .25 * sin(p.y * 1.3 + time * .6), p.y * .13 + time * .12)) + .3 * p.y;
      else if (part == FACE) {
        vec2 q = vec2(abs(p.x), p.y);
        b = 1.1 - length(q * vec2(.95 - .22 * p.y, .92)) + .35 * snoise(vec3(q * 1.5, bar * .5 + phraseIndex * 9. + snares));
        // Horns.
        b = max(b, .35 - 1.6 * abs(q.x - .55 - .55 * smoothstep(.3, 1.1, q.y)) - 2. * max(.3 - q.y, 0.));
      } else if (part == STAR) b = 14. * r - .7;
      else if (part == LOGO) b = .1 + .8 * snoise(vec3(p * .8, time * .2)) + .5 * r;
      // A build closes a black eye.
      if (part == WHIRL && wind > .02) b = min(b + 2. * wind, 5. * (r - mix(.3, .04, wind)));
      return mix(b, .25 + .9 * snoise(vec3(p * .55, time * .12)), calm * step(wind, .15) * (part == WHIRL || part == FACE ? .3 : 1.));
    }
    vec3 room(vec3 d, vec3 tint) {
      float a = d.x * .7 + d.y * .7;
      float strip = max(abs(a - .5) - .02, 0.);
      vec3 c = vec3(1, .97, .92) * 2.6 * smoothstep(.08, 0., strip) + tint * 2. * exp(-strip * 11.);
      c += tint * 2.2 * smoothstep(.3, 0., abs(a + .45) - .1);
      return c;
    }
    vec3 liquid(vec2 p) {
      vec2 e = vec2(.03, 0);
      float b = body(p), over = min(b, .6);
      vec2 lean = vec2(min(body(p + e.xy), .6) - over, min(body(p + e.yx), .6) - over) / e.x;
      // A face is one half and its mirror image.
      if (part == FACE) p.x = abs(p.x) - .25;
      // The kick's swell bends everything it passes under. Held bass bulges it.
      vec2 q = p - origin;
      float R = length(q), x = (punch(q) - front()) / .2, swell = exp(-x * x) * exp(-kickAge * 4.) * mix(1., .3, calm);
      vec2 push = q / (R + .01) * x * swell;
      p -= push * .2;
      p += .035 * bass * loud * sin(p.yx * 5. + vec2(0, 2)) * sin(bassTime * 14.);
      // Hats shiver the skin.
      p += .014 * hat * loud * sin(p.yx * vec2(38, 31) + hats * 2.);
      vec2 uv = toUv(p);
      float wide = max(res.y / 200., 1.5); // slopes over a few pixels, smooth at any size
      e = wide / res;
      float t = pigment(uv), east = pigment(uv + vec2(e.x, 0)), west = pigment(uv - vec2(e.x, 0)),
            north = pigment(uv + vec2(0, e.y)), south = pigment(uv - vec2(0, e.y));
      float fine = length(vec2(east - west, north - south)) / (2. * wide), h = rope(t, fine);
      vec2 g = vec2(rope(east, fine) - rope(west, fine), rope(north, fine) - rope(south, fine)) * res.y / (4. * wide);
      vec3 n = normalize(vec3(-g * .11 + push * 1.6 - lean * .28 + simAt(uv).xy * 9. * loud, 1));
      vec3 tint = metal(floor(t + .5) * 1.7);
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
      if (part == FACE) lit *= 1. - .6 * calm;
      // Nothing dips in the first bar of a drop.
      lit = max(lit, 1.1 * step(.001, drop) * smoothstep(6., 3., dropAge));
      float wet = smoothstep(0., .14, b + .2 * (h - .5) + .5 * swell);
      c = c * lit + tint * h * swell * .7 * loud;
      // Below the big shape the same metal runs on, deeper down and in the
      // light of the third colour. Black is kept for the tear and the blackout.
      vec3 deep = third() * (.05 + .5 * h * h) * (.35 + .4 * bassSlow + .6 * kick * loud) + c * .22;
      return mix(deep * (part == LOGO ? 1. - .7 * risen : 1.), c, wet);
    }
    vec3 chrome(vec2 p, vec3 dir, vec3 ro, mat3 spin, mat3 back, float hit) {
      vec3 n = spin * logoNormal(ro + back * dir * hit), m = reflect(dir, n), hue = logoColor(logoBar);
      // Chrome is mostly black and white: a bright sky, a hard horizon, a dark floor.
      // It slides along the bars as they turn.
      float y = .8 * m.y + .5 * m.x + .55 * p.y + .1 * sin(p.x * 6. + beat * .8) - .05;
      vec3 c = vec3(.9, .95, 1) * mix(.05, 1.6, smoothstep(0., .5, y)) * smoothstep(-.015, .015, y);
      c += vec3(.35, .4, .5) * smoothstep(-.08, -.7, y) + vec3(3) * smoothstep(.03, 0., abs(y - .3));
      c += min(liquid(p * .7 + m.xy * 1.1), 2.) * .14;
      return c * (.75 + .9 * kick) + hue * .12 * kick + (vec3(.6) + hue) * pow(1. - max(dot(n, -dir), 0.), 3.);
    }
    vec3 show(vec2 uv, vec2 p) {
      // Each bar has its own grain, from slugs that fill half the frame to threads.
      bands = grain * (1. + calm) + wind;
      // Every snare slides the ridges into the cracks.
      float slid = exp(-snareAge * 14.);
      flip = .5 * mix(1. - slid, slid, mod(snares, 2.)) * step(calm, .5);
      // The top of a build turns inside out on half beats, then quarters.
      flip += .5 * step(.55, wind) * step(.5, fract(beat * (wind > .8 ? 2. : 1.)));
      p *= 1. - .07 * kick * loud;
      vec2 seen = p, d = bladeDir(), up = vec2(-d.y, d.x);
      float s1 = bladeAt(p), along = dot(p, d), open = gape(), gap;
      // A jaw drops more than the lip lifts.
      if (part == FACE) { gap = .33 * open * max(1. - pow(along / .8, 2.), 0.); s1 += .6 * gap; p.y += .6 * gap; }
      else gap = .24 * open * (1. + .55 * snoise(vec2(along * 1.7, snares)) + .3 * pow(abs(snoise(vec2(along * 4., snares))), 2.));
      float lip = abs(s1) - gap;
      p -= sign(s1) * (up * gap + (part == FACE ? 0. : .22 * open) * d);
      vec3 c = liquid(p), hot = third();
      if (gap > .002) {
        // White-hot where it tore, black inside.
        c += (vec3(1.2) + 2. * hot) * smoothstep(.022, 0., lip) * open * open * (part == FACE ? .5 : 1.);
        if (lip < 0.) {
          c = hot * .7 * exp(lip * 110.) * open;
          if (part != FACE) {
            // Strings of it still hold the halves together, thinnest in the middle.
            float u = along * 2.6 + lip * 3. * sin(along * 3. + snares), k = floor(u);
            vec2 dice = rand2(vec2(k, snares + 9.));
            float mid = 1. - abs(lip) / gap, x = abs(fract(u) - .3 - .4 * dice.x) / 2.6;
            float thick = (.004 + .09 * pow(mid, 5.) + .022 * smoothstep(.12, 0., abs(mid - .4 * dice.x)) * open) * step(.5, dice.y);
            c += (vec3(2) * smoothstep(.5, .1, abs(x / thick - .3)) + hot * .7) * step(x, thick);
          }
          if (part == FACE) {
            // Fangs of the same metal, longest at the front.
            float at = along * (look < 1. ? 3.6 : look < 2. ? 5.5 : look < 3. ? 9. : 4.6) + .5 * step(s1, 0.), tooth = abs(fract(at) - .5) * 2.;
            float edge = 1.2 * gap * (.55 + .45 * rand(vec2(floor(at) + look * 20., s1 > 0. ? 3. : 4.))) * (1. - tooth) + lip;
            float side = fract(at) - .5;
            vec3 bone = mix(vec3(.02), vec3(1.5), smoothstep(-.1, .12, side + .1 * sin(lip * 60.))) + vec3(2) * smoothstep(.07, .0, abs(side + .2));
            c = mix(c, bone * smoothstep(0., .1, edge + .03) * (1. - .75 * calm) * (1. + snare), smoothstep(0., .008, edge));
          }
        }
      }
      if (part == FACE) {
        // Kicks open the eyes.
        vec2 e = turn(-.42) * vec2(abs(seen.x) - .5, seen.y - .3);
        float r = length(e), wide = .035 + .12 * exp(-kickAge * 3.);
        // In the quiet they hang in the dark, breathe and blink.
        wide = mix(wide, (.075 + .03 * sin(beat * PI / 4.)) * smoothstep(0., .04, abs(fract(beat / 8.) - .5)), calm);
        // Flat on top, so it glares.
        float lid = wide * (1. - pow(abs(e.x) / .27, 2.)) - (e.y > 0. ? 1.7 : 1.) * abs(e.y);
        vec3 iris = third() * (1. + 5. * kick + 2. * snare) * (.25 + pow(.5 + .5 * snoise(vec2(atan(e.y, e.x) * 5., r * 9. - bassTime * 3.)), 2.)) * smoothstep(.24, .03, r);
        iris = iris * smoothstep(0., .01, abs(e.x) - .02 * (1. - pow(e.y / .16, 2.))) + third() * .15;
        float socket = smoothstep(.0, .07, -lid) + smoothstep(.24, .32, abs(e.x));
        c = mix(c * min(socket, 1.) + third() * exp(-14. * max(-lid, 0.)) * smoothstep(.42, .1, abs(e.x)) * (.7 * kick + .5 * calm * smoothstep(.0, .03, wide)), iris, smoothstep(0., .012, lid));
      }
      c *= 1. + 1.6 * step(.001, drop) * exp(-dropAge * .4) * step(fract(beat * 2.), .4);
      // One beat of black before the drop, with a single thread of light in it.
      if (dark > 0.) {
        float a = atan(seen.y, seen.x), r = length(seen) - .62 * (1. - dark) - .12 * wave(abs(a) / PI) * (1.2 - dark);
        c = (vec3(1.6) * smoothstep(.007, 0., abs(r)) + third() * glow(r, .012)) * (.5 + .5 * sin(a + dark * 9.)) * (.7 + 2. * snare);
      }
      if (risen < .01) return c;
      // The logo stands in a black moat as solid chrome. It lands from in front.
      mat3 spin = turnY(sin(beat * PI / 8.) * .6) * turnX(.2 * sin(time * .7)), back = transpose(spin);
      float size = (.42 + .08 * kick) * (1. + 1.5 * (1. - risen));
      vec3 eye = vec3(0, 0, 5), dir = normalize(vec3(seen / size, 0) - eye), ro = back * eye;
      float hit = logoTrace(ro, back * dir), near = max(logoNear, 0.) * size;
      c *= mix(1., smoothstep(.1, .34, near), risen);
      return hit < 0. ? c : chrome(seen, dir, ro, spin, back, hit);
    }`,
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
    // A breakdown is the spiral and the eyes in turn.
    mem.quiet = s.calm > 0.85 ? 1 : s.calm < 0.2 ? 0 : (mem.quiet ?? 0);
    const part = star
      ? STAR
      : s.build > 0.4
        ? WHIRL
        : mem.quiet
          ? [WHIRL, FACE][(bar >> 2) % 2]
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
        part === FACE
          ? [0.25, 0.3]
          : part === LOGO || part === STAR || part === WHIRL || first
            ? [0, 0]
            : [side * (0.4 + 0.7 * dice(n + 0.1)), dice(n + 0.2) - 0.5];
      if (part === LOGO) [mem.form, mem.reach] = [3, first ? 1.4 : 0.9];
      if (part === FACE) [mem.form, mem.reach] = [4, first ? 0.9 : 0.5];
    }
    if (s.hats !== mem.hats) [mem.hats, mem.hatAt] = [s.hats, s.time];
    // One beat of black before a drop.
    mem.dark = s.due < 1.05 && !star ? Math.min(1, (mem.dark ?? 0) + 0.05) : 0;
    const logo =
      !mem.quiet && (star ? s.dropAge >= 8 : part === LOGO) && !mem.dark;
    ease("up", logo ? 1 : 0, logo ? 0.22 : 0.3);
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
      star ? 1 : [0.45, 0.45, 1.5, 0.8][bar % 4],
      s.time - (mem.hatAt ?? -9),
      // Slow at first, then very fast.
      s.build ** 2.5,
    ];
  },
} satisfies Scene;
