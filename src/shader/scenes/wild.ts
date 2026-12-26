// The Swallow: glossy creatures that sing the track, each with the next one
// waiting in its throat. Bass works the jaw and the mids shape the mouth. A
// kick throws you down the throat. A snare bites the whole screen shut, or
// sweeps it with eye lasers. Hats chatter the teeth. The front teeth are the
// logo's bars, and the chrome logo gets chewed and spat at the lens.
//
// Shots change every four bars and each 16 bars has its own running order:
// the fall (three cameras), a flip book of mixed-up faces, a choir, a duel,
// and the feast, seen from inside a mouth that eats somebody on every snare.
// In a breakdown it falls asleep. The way it wakes takes turns: a bubble that
// pops into the dark, a sneeze, or a bite that breaks the screen in half.
import type { Scene } from "../scene";

const clamp = (x: number, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, x));
const FALL = 0,
  FLIP = 1,
  CHOIR = 2,
  DUEL = 3,
  FEAST = 4;
// Four shots of four bars, one row per 16 bars.
const ORDER = [
  [FALL, FLIP, FEAST, CHOIR],
  [FEAST, FALL, CHOIR, DUEL],
  [FALL, DUEL, FLIP, FALL],
];

export default {
  name: "The Swallow",
  byHand: true,
  common: `
    #define DEPTH own[0]
    #define JAW own[1]
    #define WIDE own[2]
    #define SHOT own[3]
    #define VARY own[4]
    #define SLEEP own[5]
    #define BUBBLE own[6]
    #define RUSH own[7]
    #define BITE own[8]
    #define ENTER own[9]         // how the next drop, or this one, arrives
    #define TENSE own[10]
    #define HUSH own[11]
    #define WAKE own[12]
    #define LOGO own[13]         // 0 to 1 chewed, 1 to 2 spat at the lens
    #define LID own[14]
    #define AGE own[15]
    const float NEST = 3.5;      // how much smaller the next creature is
    const float LIP = .1;        // half the width of a lip
    const int KINDS = 9;
    const vec3 SKIN[KINDS] = vec3[](vec3(.01, .12, .9), vec3(.95, .02, .22), vec3(.95, .6, .0),
      vec3(.03, .6, .06), vec3(.75, .8, .55), vec3(.36, .03, .9), vec3(1., .17, .01), vec3(1., .06, .45), vec3(.02, .018, .035));
    const vec3 MARK[KINDS] = vec3[](vec3(.0, .9, .85), vec3(1., .75, .1), vec3(.01, .008, .02),
      vec3(.9, .02, .5), vec3(.7, .0, .02), vec3(.1, 1., .35), vec3(.02, .03, .3), vec3(.0, .8, .95), vec3(.35, .9, .0));
    const vec3 LIPS[KINDS] = vec3[](vec3(1., .12, .02), vec3(.1, .7, .9), vec3(.75, .01, .55),
      vec3(1., .55, .02), vec3(.02, .02, .03), vec3(1., .05, .25), vec3(.0, .75, .6), vec3(.5, 1., .0), vec3(.8, .0, .03));
    const vec3 IRIS[KINDS] = vec3[](vec3(1., .5, .02), vec3(.2, 1., .3), vec3(.05, .8, 1.),
      vec3(1., .85, .1), vec3(1., .03, .02), vec3(1., .2, .6), vec3(.4, .3, 1.), vec3(1., .9, .0), vec3(1., .02, .0));

    // The creature being drawn. meet() fills these in.
    float fId, fOpen, fU, fL, fW, fEyes, fR, fBuzz;
    int fKind;
    vec3 cSkin, cMark, cLip, cIris;
    vec2 fEye[3];
    // Set by whoever draws it.
    float gLid = 0., gMood = 0.;     // mood: -1 dread, 1 rage
    float gNext = -1.;               // who is in its throat, if not the next
    vec3 gStare = vec3(0);           // only the eyes, for the dark
    int kindOf(float id) { return int(mod(id, float(KINDS)) + .5) % KINDS; }
    // Its colour, or its loudest one if it is black or bone.
    vec3 coat(float id) { int k = kindOf(id); return k == 4 || k == 8 ? MARK[k] : SKIN[k]; }
    vec2 gaze(float n) {
      if (mod(n, 4.) < .5 || TENSE > .4) return vec2(0, -.08);
      return (vec2(rand(n), rand(n + 50.)) - .5) * vec2(1.7, 1.3);
    }
    void meet(float id, float open, float wide) {
      fId = id; fOpen = open; fKind = kindOf(id);
      cSkin = SKIN[fKind]; cMark = MARK[fKind]; cLip = LIPS[fKind]; cIris = IRIS[fKind];
      fU = .012 + .6 * open; fL = .02 + .9 * open;
      // Round for a low note, wide for the mids.
      fW = mix(.42, .92, max(wide, smoothstep(.6, 1., open)));
      if (fKind == 7 || fKind == 8) fW *= 1.18;
      if (fKind == 3 || fKind == 4) fW *= .86;
      fEyes = fKind == 2 || fKind == 5 ? 1. : fKind == 1 || fKind == 6 || fKind == 8 ? 3. : 2.;
      fR = fKind == 3 ? .33 : fKind == 4 ? .2 : fKind == 7 ? .27 : fKind == 8 ? .16 : fEyes < 2. ? .43 : fEyes < 3. ? .35 : .26;
      float y = fU + 2. * LIP + fR + .1;
      vec2 a = fEyes < 2. ? vec2(0, y) : vec2(fEyes < 3. ? -.42 : -.6, y);
      if (fKind == 3) a = vec2(0, y);
      if (fKind == 4) a = vec2(-.25, y + .12);
      if (fKind == 7) a = vec2(-.62, y + .62);
      if (fKind == 8) a = vec2(-.36, y);
      fEye[0] = a;
      fEye[1] = fKind == 3 ? vec2(0, y + .7) : vec2(-a.x, a.y);
      fEye[2] = vec2(0, a.y + (fKind == 8 ? .2 : .32));
      // They stand out on the kick, and when it wakes.
      fR *= 1. + (.16 * kick + .4 * WAKE) * (1. - SLEEP);
    }
    // Lips buzz with the actual waveform. Once per creature, it is only slow.
    void buzz(float x) {
      fBuzz = 0.;
      for (int i = -1; i < 2; i++) fBuzz += wave(clamp(.5 + x * .3 + float(i) * .018, 0., 1.));
      fBuzz *= .07 * bass * smoothstep(1., .4, abs(x));
    }
    float oval(vec2 q, vec2 r) {
      float k0 = length(q / r), k1 = length(q / (r * r));
      return k0 < 1. ? (k0 - 1.) * min(r.x, r.y) : k0 * (k0 - 1.) / max(k1, 1e-4);
    }
    float mouthD(vec2 q) {
      q.y += fBuzz;
      float smile = fKind == 3 || fKind == 6 || fKind == 4 ? 1.6 : -1.6;
      if (gMood < -.5) smile = 2.6;
      if (gMood > .5) smile = -2.4;
      q.y += .13 * (1. - fOpen) * (q.x * q.x - .2) * smile;
      return oval(q, vec2(fW, q.y > 0. ? fU : fL));
    }
    float headD(vec2 q) {
      // Each kind has its own silhouette. top, bottom, half width.
      vec3 s = fKind == 3 ? vec3(1.72, 1.1, .96) : fKind == 4 ? vec3(1.02, 1.75, .92) : fKind == 7 ? vec3(.52, .98, 1.16) :
               fKind == 8 ? vec3(.74, 1.05, 1.42) : vec3(1.12, 1.14, 1.2);
      vec2 c = vec2(0, .34 + .3 * fU);
      vec2 e = q - c;
      s.z += .12 * kick + .12 * max(fW - .8, 0.);
      // Cheeks swing on the bass.
      s.z += .09 * bass * sin(beat * PI * 2.) * smoothstep(.6, -.6, e.y);
      vec2 r = vec2(s.z, e.y > 0. ? s.x + .4 * fU : s.y + .82 * fL);
      // One scale inside, or the two halves meet in a visible seam.
      float k = length(e / r), d = k < 1. ? (k - 1.) * .9 * s.z : oval(e, r);
      vec2 a = vec2(abs(q.x), q.y - .7 * fU);
      for (int i = 0; i < int(fEyes); i++) d = smin(d, length(q - fEye[i]) - fR * 1.25, .25);
      if (fKind == 7) d = smin(d, seg(q, vec2(sign(q.x) * .45, fU + .3), fEye[q.x < 0. ? 0 : 1]) - .11, .12);
      else if (fKind == 2 || fKind == 6) {        // horns
        vec2 h = a - vec2(.72, 1.15);
        h = turn(.5 + .5 * h.y) * h;
        d = smin(d, max(abs(h.x) - .2 * (1. - h.y / .8), -h.y - .4), .12);
      } else if (fKind == 1 || fKind == 5) {      // ears, which flap
        vec2 h = turn(-.75 - .5 * kick) * (a - vec2(1.25, .95));
        d = smin(d, (length(h / vec2(.24, .62)) - 1.) * .24, .1);
      } else if (fKind == 0) {                    // a tuft that stands up
        k = clamp(floor(q.x / .2 + .5), -2., 2.);
        vec2 h = q - vec2(k * .2, 1.4 + .4 * fU - .04 * k * k);
        h.x -= .12 * k * h.y;
        d = smin(d, (abs(h.x) - .09 * (1. - h.y / (.42 + .35 * kick + .3 * spec(.2 + .1 * abs(k))))) * .9 + step(h.y, -.3), .06);
      } else if (fKind == 8) {                    // spines all round
        float an = atan(e.y, e.x);
        d -= .16 * pow(abs(sin(an * 9.)), 3.) * smoothstep(-.2, .5, e.y) * (.4 + kick);
      }
      return d;
    }
    float dome(float d, float w) { d = 1. - clamp(d / w, 0., 1.); return sqrt(max(1. - d * d, 0.)); }
    float sniff() { return 1. + (ENTER == 1. ? 2.2 * TENSE : 0.); }
    vec2 noseAt() { return vec2(0, fKind == 3 ? fU + 2. * LIP - .02 : fKind == 4 ? fU + .3 : fU + 2. * LIP + .08 + .1 * (sniff() - 1.)); }
    bool hasNose() { return fEyes > 1. && fKind != 8; }
    float skinH(vec2 q) {
      float h = .55 * dome(-headD(q), .75), m = mouthD(q);
      float t = (m - LIP) / LIP;
      h += .17 * sqrt(max(1. - t * t, 0.));
      h -= .05 * exp(-pow((m - 2.3 * LIP) / .05, 2.));
      for (int i = 0; i < int(fEyes); i++) {
        float e = length(q - fEye[i]);
        h += .1 * exp(-pow((e - fR * 1.12) / .07, 2.));
        // A shut lid is the eyeball under skin.
        h = max(h, mix(-1., .5 + .8 * sqrt(max(fR * fR - e * e, 0.)), step(e, fR)));
      }
      vec2 n = (q - noseAt()) / (vec2(.2, .11) * sniff());
      if (hasNose()) h += .12 * sniff() * sqrt(max(1. - dot(n, n), 0.));
      h += .012 * snoise(q * 7. + fId * 9.);
      return h;
    }
    // Every kind has its own markings, and the sound is in them.
    float hide(vec2 q, float d) {
      float n = snoise(q * 2.3 + fId * 5.);
      if (fKind == 2) return smoothstep(.0, .12, sin(q.y * 17. + n * 2.5 + 3. * abs(q.x)) - 1.3 + 1.2 * abs(q.x));
      if (fKind == 1 || fKind == 6) {     // spots, one band each, that swell
        vec2 g = q * 4.5; g.x += .5 * mod(floor(g.y), 2.);
        vec2 cell = floor(g);
        return smoothstep(.04, -.04, length(g - cell - .5) - .12 - .36 * spec(rand(cell + fId) * .9));
      }
      if (fKind == 3) return smoothstep(-.1, .1, sin(d * 34. + bassTime * 9.) - .2); // rings that crawl in
      if (fKind == 5) return smoothstep(.55, .6, 1. - abs(snoise(q * 2.6 + .3 * n + vec2(0, midTime * .3))));
      if (fKind == 4) return smoothstep(.05, .1, abs(q.x) - .07 - .05 * n) * smoothstep(.0, .06, sin(q.y * 11. + abs(q.x) * 6.) - .55); // war paint
      if (fKind == 7) return smoothstep(-.06, .06, sin(q.x * 13. + 2. * n + 3. * sin(q.y * 4. + bassTime * 3.)));
      if (fKind == 8) return smoothstep(.75, .95, 1. - abs(snoise(q * 1.9 + .25 * n)));  // glowing cracks
      return smoothstep(.12, .2, snoise(q * 3.2 + .5 * n));
    }
    vec3 gloss(vec3 n, vec3 base, float wet) {
      vec3 key = normalize(vec3(-.45, .65, .7)), r = reflect(vec3(0, 0, -1), n);
      float d = max(dot(n, key), 0.), rim = pow(1. - n.z, 3.);
      vec3 c = base * (.05 + .85 * d * d + .25 * max(n.y, 0.));
      // The throat lights the edges from behind.
      c += base * rim * (.4 + 1.6 * kick);
      c += deckColor() * rim * (.2 + .8 * bass);
      c += wet * vec3(1.5) * smoothstep(.9, .97, dot(r, key));
      c += wet * brand(.5) * .9 * smoothstep(.93, .98, dot(r, normalize(vec3(.8, -.2, .5))));
      return c;
    }
    vec3 eyeball(vec2 u) {
      vec3 n = vec3(u, sqrt(max(1. - dot(u, u), 0.)));
      vec2 look = mix(gaze(snares), gaze(snares - 1.), exp(-snareAge * 40.));
      vec3 g = normalize(vec3(look * .8, 1.));
      vec3 side = normalize(cross(vec3(0, 1, 0), g)), up = cross(g, side);
      vec2 i = vec2(dot(n, side), dot(n, up));
      float r = length(i) + (dot(n, g) < 0. ? 2. : 0.), a = atan(i.y, i.x);
      float hole = (.13 + .2 * bass + .1 * kick) * (gMood < -.5 ? .45 : 1.), size = gMood < -.5 ? .4 : .56;
      float veins = pow(1. - abs(snoise(vec3(vec2(cos(a), sin(a)) * 1.6, r * 3. + fId))), 9.) * smoothstep(.5, 1., r);
      vec3 c = mix(vec3(.85, .85, .8), vec3(.9, .02, .03), veins * (.3 + .7 * energy));
      float fibre = .5 + .5 * snoise(vec3(vec2(cos(a), sin(a)) * 5., r * 2. + fId));
      float level = spec(abs(a) / PI);
      vec3 iris = cIris * (.25 + .7 * fibre + 2.5 * level * smoothstep(hole + .3 * level + .05, hole, r));
      iris *= smoothstep(size, size - .14, r) * .95 + .05;
      c = mix(c, iris, smoothstep(size + .02, size - .02, r));
      vec2 slit = fKind == 2 || fKind == 3 || fKind == 8 ? vec2(2.2, .62) : vec2(1);
      c *= smoothstep(hole, hole + .03, length(i * slit));
      c *= .25 + .75 * smoothstep(1., .55, length(u + vec2(0, .1)));
      // The last picture is reflected in it.
      c += prev(toUv(vec2(-u.x, u.y) * 1.2)) * .16 * n.z;
      vec2 w = u - vec2(-.32, .36);
      c += 1.8 * smoothstep(.17, .13, max(abs(w.x + w.y * .2), abs(w.y)));
      c += .5 * smoothstep(.09, .06, length(u - vec2(.35, -.35)));
      return c;
    }
    // d is headD(q).
    vec3 skin(vec2 q, float d, float px) {
      vec2 e = vec2(.006 + px, 0);
      float h = skinH(q);
      vec3 n = normalize(vec3(h - skinH(q + e.xy), h - skinH(q + e.yx), e.x * 1.1));
      float m = mouthD(q);
      float mark = hide(q, d), band = pow(spec(clamp(.3 + .6 * abs(q.x), 0., 1.)), 2.);
      vec3 base = mix(cSkin, cMark, mark) * mix(vec3(1), vec3(.18, .16, .4), SLEEP);
      vec3 c = gloss(n, base, .8);
      // Markings glow with the treble: lows by the nose, highs at the ears.
      c += cMark * mark * (1.6 * band + (fKind == 8 ? .5 + kick : 0.));
      float lip = smoothstep(2. * LIP + .012, 2. * LIP - .012, m);
      if (lip > 0.) {
        vec3 ln = normalize(n + vec3(.16 * snoise(vec3(normalize(q + 1e-4) * 9., m * 5.)), 0, 0));
        c = mix(c, gloss(ln, cLip, 1.3), lip);
      }
      c *= mix(1., .25, exp(-pow((m - 2. * LIP) / .035, 2.)));
      if (hasNose()) {
        vec2 o = q - noseAt();
        o = vec2(abs(o.x) - .085 * sniff(), o.y + .02 * sniff()) / sniff();
        c *= smoothstep(.02, .045, length(o * vec2(.8, 1.2)));
      }
      float peek = ENTER == 0. ? SLEEP * .7 * smoothstep(.55, .62, TENSE) : 0.;
      // Only the nearest eye. Drawing all three is slow to compile.
      int i = 0;
      for (int k = 1; k < int(fEyes); k++) if (length(q - fEye[k]) < length(q - fEye[i])) i = k;
      vec2 eye = i == 0 ? fEye[0] : i == 1 ? fEye[1] : fEye[2], u = (q - eye) / fR;
      float r = length(u), arch = sqrt(max(1. - u.x * u.x * .8, 0.));
      // Rage pulls the lids down towards the nose, dread the other way.
      float inward = abs(eye.x) < .01 ? abs(u.x) - .5 : u.x * sign(eye.x);
      float gap = mix(1.15, -.02, max(gLid - (i == 1 || fEyes < 2. ? peek : 0.), 0.));
      float top = gap * arch - max(gMood, 0.) * (.42 - .5 * inward) * step(.05, gap);
      float open = smoothstep(-.03, .03, min(top - u.y, u.y + gap * .9 * arch)) * smoothstep(1., .96, r);
      if (open > 0.) {
        vec3 ball = eyeball(u) * mix(.35, 1., smoothstep(0., .35, top - u.y));
        c = mix(c, ball, open);
        gStare += ball * open;
      }
      c *= mix(1., .3, exp(-pow((r - 1.02) / .05, 2.)));
      // Brows do most of the acting.
      if (abs(gMood) > .1 && fKind != 7) {
        float tilt = gMood * .42, lift = 1.22 - .3 * max(gMood, 0.) + .3 * max(-gMood, 0.) + .2 * kick;
        vec2 b = vec2(abs(eye.x) < .01 ? abs(u.x) : -inward + 0., u.y - lift);
        if (abs(eye.x) < .01) b.y -= tilt * (b.x - .4); else b.y += tilt * b.x;
        float bd = length(vec2(max(abs(b.x) - .85, 0.), b.y)) - .24 * (1. - .45 * abs(b.x)) - .03 * snoise(vec2(u.x * 9., fId));
        vec3 hair = vec3(.008, .006, .01) + .06 * cLip * smoothstep(.0, .1, b.y) * (.6 + .4 * snoise(vec2(u.x * 14., u.y * 3.)));
        c = mix(c, hair, smoothstep(.04, -.02, bd));
      }
      return c;
    }
    vec4 over(vec4 o, vec3 c, float a) { return vec4(mix(o.rgb, c, a), mix(o.a, 1., a)); }
    // Teeth, tongue and uvula. a is cover.
    vec4 inside(vec2 q, float px) {
      vec4 o = vec4(0);
      float len = .09 + .13 * fOpen, pitch = .2 * fW / .6;
      // The uvula swings on the bass.
      if (fOpen > .25) {
        float ul = .28 * fU + .06, sway = .7 * bass * sin(beat * PI + fId);
        vec2 u = turn(sway * smoothstep(0., -ul, q.y - fU)) * (q - vec2(0, fU * .98));
        float ud = smin(seg(u, vec2(0), vec2(0, -ul)) - .045, length(u - vec2(0, -ul)) - .085, .08);
        if (ud < px) o = over(o, gloss(normalize(vec3(u.x * 12., (u.y + ul) * 7., .8)), mix(cLip, vec3(.9, .04, .08), .6), 1.2), smoothstep(px, -px, ud));
      }
      vec2 t = q - vec2(.14 * sin(midTime * 3. + fId), -fL + .02 + .1 * high);
      float td = (length(t / vec2(fW * .62, .1 + .22 * fL)) - 1.) * .2;
      if (td < px) {
        vec3 n = normalize(vec3(t.x * 1.6, .5 + t.y * 3., .6));
        n.xy += .12 * snoise(t * 22.);
        vec3 c = gloss(normalize(n), vec3(.8, .03, .1), .7) * smoothstep(0., .03, abs(t.x) + .012);
        o = over(o, c, smoothstep(px, -px, td));
      }
      // Drool hangs off the teeth and lets go of a drop now and then.
      if (fOpen > .3) for (int i = 0; i < 2; i++) {
        float life = fract(beat * .125 + float(i) * .37 + fId * .13), x = (float(i) - .5) * 1.25 * fW + .03 * sin(q.y * 7. + beat * 1.5);
        float y = fU * .7 - q.y, l = (fU + fL) * (.1 + .4 * life * life), d = abs(q.x - x);
        float w = .012 + .05 * exp(-max(y, 0.) * 9.);
        float sd = smin(max(d - w, max(-y, y - l)), length(vec2(d, (y - l) * .7)) - .042, .05);
        vec3 n = normalize(vec3((q.x - x) * 22., .3, .7));
        o = over(o, vec3(.12, .16, .13) + o.rgb * .5 + 1.4 * smoothstep(.93, .98, dot(n, normalize(vec3(-.5, .4, .7)))), .85 * smoothstep(px, -px, sd));
      }
      // Lower pegs. One jumps on every hat.
      float x = q.x / .17, k = clamp(floor(x + .5), -4., 4.);
      float base = -fL * sqrt(max(1. - pow(k * .17 / fW, 2.), 0.));
      float chat = hat * (mod(k + hats, 3.) < .5 ? 1. : .25);
      vec2 b = vec2((x - k) * .17, q.y - base - .13 * chat);
      float bd = length(max(abs(b) - vec2(.045, .05 + .1 * fOpen + .04 * rand(vec2(k, fId))), 0.)) - .025;
      if (fKind == 8) bd = max(abs(b.x) - .085 * (1. - b.y / (.2 + .3 * fOpen)), -b.y) * .8;
      vec3 bone = gloss(normalize(vec3(b.x * 14., .5, 1)), vec3(1., .8, .45), .6) + 2.5 * chat * vec3(1., .95, .8);
      o = over(o, bone, smoothstep(px, -px, bd) * step(abs(k * .17), fW));
      // Needles for the one that is all teeth.
      if (fKind == 8) {
        x = q.x / .15; k = floor(x + .5);
        float top = fU * sqrt(max(1. - pow(k * .15 / fW, 2.), 0.));
        b = vec2((x - k) * .15, top - q.y + .1 * hat * mod(k + hats, 2.));
        bd = max(abs(b.x) - .075 * (1. - b.y / (.15 + .55 * fOpen * (.6 + .4 * rand(vec2(k, 9))))), -b.y) * .8;
        return over(o, gloss(normalize(vec3(b.x * 14., .2, 1)), vec3(.95, .95, .8), .8) * (.7 + hat), smoothstep(px, -px, bd) * step(abs(k * .15), fW));
      }
      // The logo's four bars.
      float lx = (q.x - LEAN * (q.y - fU * .6)) / pitch + 1.5;
      k = clamp(floor(lx + .5), 0., 3.);
      float cx = (k - 1.5) * pitch, top = fU * sqrt(max(1. - pow(cx / fW, 2.), 0.));
      vec2 g = vec2((lx - k) * pitch, q.y - top - .1 * hat * step(mod(k + hats, 4.), .5));
      float half_ = len * (.35 + .75 * uBars[int(k)] / 12.);
      vec2 bx = abs(g) - vec2(pitch * .2, half_);
      float gd = length(max(bx, 0.)) + min(max(bx.x, bx.y), 0.) - .03;
      if (gd < px) {
        float edge = smoothstep(-.035, 0., gd);
        vec3 n = normalize(vec3(g.x * 9. * edge, -.35 * edge - .1, .8));
        vec3 c = logoColor(k) * (.35 + .7 * kick + .6 * spec(.1 + .25 * k)) * (.6 + .8 * smoothstep(-half_, half_, g.y));
        c += logoColor(k) * min(logoEnv(reflect(vec3(0, 0, -1), n)), 2.) * .5 + .5 * smoothstep(.012, .0, abs(g.x + pitch * .1)) * step(gd, -.02);
        vec2 s = g - vec2(-.02, -.5 * half_);
        c += 7. * hat * exp(-360. * dot(s, s)) * step(mod(k + hats, 4.), .5);
        o = over(o, c, smoothstep(px, -px, gd));
      }
      return o;
    }
    // Inside of creature id: wet ribs that ripple with the bass, lit by
    // whatever each kick sends down.
    vec3 gullet(vec2 q, float id) {
      int k = kindOf(id);
      vec2 dir = normalize(q + 1e-5);
      float r = length(q * vec2(.85, 1.)), a = atan(q.y, q.x);
      float down = log(max(r, .02)) / log(NEST) - id;
      vec3 z = vec3(dir * 1.7, down * 5.);
      float n0 = snoise(z), fold = snoise(vec3(dir * 4.5, down * 2.5));
      float w = down * TAU * 4. + .8 * n0 - bassTime * 1.2 + .5 * sin(a * 3. + id);
      float rib = .5 + .5 * sin(w), deep = pow(rib, .6);
      // Ring muscle with a dark crease between, folds running along it.
      vec3 n = normalize(vec3(dir * (-.55 + 1.1 * cos(w) * (1. - rib * .5)) + vec2(-dir.y, dir.x) * fold * .55, .75));
      vec3 raw = k == 3 || k == 8 ? vec3(.07, .3, .0) : k == 5 || k == 0 ? vec3(.12, .0, .2) : vec3(.42, .004, .008);
      vec3 flesh = mix(raw, raw * .3 + SKIN[k] * .25, k == 4 ? 0. : .35) * (.35 + .65 * deep);
      vec3 c = flesh * (.05 + .55 * max(dot(n, normalize(vec3(-.3, .8, .5))), 0.));
      c *= smoothstep(0., .5, rib) * .93 + .07;
      float vein = pow(1. - abs(snoise(vec3(dir * 2.2, down * 3.) + n0 * .4)), 14.);
      float lit = past(abs(a) / PI * .8, clamp(.25 * r, 0., 1.));
      c = mix(c, raw * .15 + MARK[k] * .55 * lit * lit * lit, vein * .75);
      // Light runs down from the lens on the kick.
      float at = exp(-kickAge * 5.5) * 2.4;
      c += flesh * (.35 + 4. * max(n.y * .5 + .4 + .3 * fold, 0.)) * rib * rib * exp(-pow((r - at) / (.12 + .4 * at), 2.)) * exp(-kickAge * 3.);
      // Slime.
      vec3 key = normalize(vec3(-.35, .55, .75));
      float wet = max(dot(reflect(vec3(0, 0, -1), n), key), 0.);
      c += (vec3(.9, .85, .8) * .8 + flesh) * pow(wet, 40.) * (.7 + 1.4 * kick) * smoothstep(.1, .5, rib);
      return c * mix(1., .04, SLEEP) * smoothstep(0., .5, r + .15);
    }
    // They rock from side to side, every other one the other way.
    mat2 nod() { return turn(.16 * sin(beat * PI * .5) * (mod(fId, 2.) * 2. - 1.) * (1. - .7 * SLEEP)); }
    // One creature and, down its throat, the ones it swallowed. a is cover.
    vec4 being(vec2 q, float id, float open, float wide, float px, int levels) {
      vec3 sum = vec3(0);
      float left = 1., shade = 1., cover = 0.;
      for (int i = 0; i < levels; i++) {
        meet(i == 1 && gNext >= 0. ? gNext : id + float(i), open, wide);
        vec2 h = nod() * q;
        buzz(h.x);
        float d = headD(h), head = smoothstep(px, -px, d), gone = smoothstep(px, -px, mouthD(h)) * head;
        if (i == 0) cover = head;
        else if (left * (1. - head) > .003) sum += left * (1. - head) * shade * gullet(q, id + float(i) - 1.);
        if (left * (head - gone) > .003) sum += left * (head - gone) * shade * skin(h, d, px);
        left *= gone;
        if (left < .003) break;
        // Deeper is darker, and the lip throws a shadow in.
        shade *= .75 * smoothstep(-.02, .22, -mouthD(h)) + .06;
        vec4 bits = inside(h, px);
        sum += left * bits.rgb * min(shade * 2., 1.) * (bits.a > 0. ? 1. : 0.);
        left *= 1. - bits.a;
        q = (q - vec2(0, -.04)) * NEST;
        px *= NEST;
        open = JAW * .9;
        if (i == levels - 1) sum += left * shade * gullet(q * .5, fId);
      }
      return vec4(sum, cover);
    }
    // Teeth as wide as the screen. gap 0 is shut. back 1 sees them from inside.
    vec4 jaws(vec2 p, float gap, float id, float back) {
      const float pitch = .36;
      vec4 o = vec4(0);
      vec3 gum = mix(SKIN[kindOf(id)], vec3(.6, .01, .05), .85);
      for (float s = -1.; s < 2.; s += 2.) {
        vec2 q = vec2(p.x + (s > 0. ? .5 * pitch : 0.), s * p.y);
        float k = floor(q.x / pitch + .5), x = q.x - k * pitch, rnd = rand(vec2(k + 40., mod(id, 90.) * 2. + s));
        float bar = s > 0. ? k + 1. : -1.;
        bool ours = bar >= 0. && bar < 4.;
        float y = q.y - gap * 1.75 * (1. - .1 * p.x * p.x) + .03 + (ours ? .008 * uBars[int(bar)] : .1 * rnd);
        float w = pitch * (.48 - .02 * rnd);
        if (kindOf(id) == 8 || mod(k + id, 5.) < .5 && !ours) w *= smoothstep(-.25, .5, y);
        float d = length(max(vec2(abs(x) - w + .08, .08 - y), 0.)) - .08;
        float line = .6 + .1 * cos(TAU * x / pitch);
        if (y > line - .02) {
          float in_ = y - line;
          vec3 n = normalize(vec3(sin(TAU * x / pitch) * .5, s * (.9 - in_ * 5.), .8) + .15 * snoise(p * 5.));
          o = over(o, gloss(n, gum, 1.) * (.4 + .5 * kick + .4 * snare) * smoothstep(-.02, .03, in_ + .01), 1.);
        } else if (d < .004) {
          vec3 bone = ours ? logoColor(bar) * 1.15 : rnd > .88 ? vec3(1., .55, .05) : mix(vec3(1., .93, .75), vec3(.85, .65, .25), smoothstep(.1, .6, y) * .8);
          vec3 n = normalize(vec3(x / w * .9, -s * smoothstep(.16, .0, y), .8));
          float metal = !ours && rnd > .88 ? 1. : 0.;
          vec3 c = gloss(n, bone, 1.) + bone * (.35 + metal * logoEnv(reflect(vec3(0, 0, -1), n)) * .4);
          c *= smoothstep(w, w * .86, abs(x)) * .75 + .25;
          // From inside only the edges catch the light.
          c = mix(c, bone * (.035 + .5 * pow(abs(x) / w, 5.) * (.3 + kick) + .5 * smoothstep(.12, 0., y)), back);
          o = over(o, c, smoothstep(.004, -.004, d));
        }
      }
      return o;
    }
    vec3 rays(vec2 p, vec3 a, vec3 b, float seed) {
      float an = atan(p.y, p.x) / TAU * 14. + seed * .37 + beat * .12;
      float f = abs(fract(an) - .5) * 2.;
      return mix(a, b, smoothstep(-.03, .03, (f - .5) * length(p)));
    }
    vec2 camera(vec2 p) {
      // The fall has three cameras: swaying, a corkscrew, and upside down
      // every other creature.
      if (VARY == 1.) return turn(DEPTH * .9) * p + .18 * vec2(sin(beat * .39), cos(beat * .31));
      if (VARY == 2.) return turn(PI * (floor(DEPTH) + smoothstep(.3, 1., fract(DEPTH)))) * p + vec2(.35 * sin(DEPTH * 2.4), 0);
      return turn(.1 * sin(beat * PI / 8.)) * p + vec2(.12 * sin(beat * PI / 8.), 0);
    }
    // From the screen to the creature in front.
    vec2 into(vec2 p, float view, out float s) {
      s = pow(NEST, fract(DEPTH));
      vec2 at = vec2(0, .3), hole = vec2(0, -.04) * NEST / (NEST - 1.);
      return p * view / s + hole + (at - hole) / s;
    }`,
  warp: `
    vec3 warp(vec2 uv, vec2 p) {
      p = turn(.02 * sin(beat * PI / 16.)) * p * (.95 - .05 * RUSH);
      return max(prev(toUv(p)) * .85 - .004, 0.);
    }`,
  draw: `
    vec4 draw(vec2 uv, vec2 p) {
      vec3 sum = vec3(0);
      vec2 screen = p, q;
      // Every shot sets up one or two creatures. They are drawn in one place,
      // because each call to being() is a lot of shader to compile.
      float s = 1., id, open, wide = WIDE, px, lit = 1., edge = 1., rim = 1., who = 0., jump = 0.;
      int levels = 1, passes = 1;
      gLid = LID;
      gMood = TENSE > .3 ? (ENTER == 2. ? 1. : ENTER == 1. ? -1. : 0.) : drop > .1 && SLEEP < .5 ? 1. : 0.;
      p /= 1. + .07 * kick * (1. - SLEEP);
      if (SHOT == 2.) {
        // The choir. One column sings at a time and leaps on the kick.
        float turnNo = floor(AGE / 4.), cols = turnNo == 0. ? 2. : turnNo == 1. ? 4. : turnNo == 2. ? 7. : 4.;
        float rows = cols < 3. ? 1. : cols < 5. ? 2. : 4.;
        vec2 size = vec2(2. * res.x / res.y / cols, 2. / rows);
        float col = clamp(floor(p.x / size.x + cols * .5), 0., cols - 1.);
        float sing = mod(kicks * (cols > 5. ? 3. : 1.), cols);
        lit = col == sing ? 1. : 0.;
        float up = p.y - lit * size.y * .5 * kick * (1. - kick) * 3.;
        float row = floor(up / size.y + rows * .5);
        vec2 mid_ = vec2((col - cols * .5 + .5) * size.x, (row - rows * .5 + .5) * size.y);
        float fit = 3.1 / min(size.x * 1.08, size.y);
        q = (vec2(p.x, up) - mid_) * fit + vec2(0, .3);
        float voice = spec(clamp((col + .5) / cols, .03, .97));
        gLid = max(mod(col + row - hats, 5.) < .5 ? 1. : 0., .25 * (1. - lit));
        gMood = lit * step(4., mod(snares, 8.));
        id = mod(snares * 4. + 1., 9.) + 9.;
        open = clamp(mix(voice * voice, JAW, lit), .02, 1.);
        wide = mix(1. - voice, WIDE, lit);
        px = fit * 2. / res.y;
        // A snare turns the lights on behind them, one flat colour.
        sum = hsv(snares * .38, .95, 1.) * (exp(-snareAge * 6.) * 1.1 + .015) + deckColor() * lit * (.05 + .35 * kick);
        rim = smoothstep(.0, .012, size.x * .5 - abs(p.x - mid_.x) - .004) * .9 + .1;
      } else if (SHOT == 3.) {
        // The duel. Hits take turns, and each one is a lunge.
        float hits = kicks + snares, age = min(kickAge, snareAge);
        who = mod(hits, 2.);
        jump = exp(-age * 5.5) * (1. - exp(-age * 90.)) * 1.15;
        float split = p.x - LEAN * p.y - (who * 2. - 1.) * -.35 * jump + .05 * abs(fract(p.y * 3.) - .5);
        float side = split < 0. ? 0. : 1.;
        float base = floor(DEPTH);
        vec3 far = coat(base + 1. - side);
        sum = rays(p - vec2((side * 2. - 1.) * .95, 0), far * .03, far * (.1 + .5 * (side == who ? jump : 0.)), side * 5. + hits);
        sum *= smoothstep(.0, .02, abs(split));
        passes = 2;
      } else if (SHOT == 4.) {
        // The feast. We are in the mouth. A kick brings somebody closer.
        gMood = -1.;
        p.x += .1 * sin(beat * PI * .5);
        q = into(p, 2.3, s);
        id = floor(DEPTH);
        vec3 sky = coat(id + 4.);
        sum = rays(p, sky * (.02 + .1 * kick), sky * (.12 + .75 * kick), id);
        open = JAW;
        px = 4.6 / s / res.y;
        levels = 2;
      } else {
        float f = fract(DEPTH), view = 1.5;
        id = floor(DEPTH);
        p = camera(p);
        if (SHOT == 1.) p = screen;
        if (TENSE > .01) p /= 1. + (ENTER == 2. ? .75 * TENSE * TENSE : ENTER == 1. ? .3 * TENSE * (.5 + .5 * phase) : 0.);
        if (ENTER == 1.) p += TENSE * vec2(.05 * sin(time * 70.) * TENSE * TENSE, -.3 * phase);
        // The flip book: every snare turns a strip, every other kick too.
        if (SHOT == 1.) {
          view = 1.3;
          float turns = snares + floor(kicks * .5), age = mod(kicks, 2.) < .5 ? min(kickAge, snareAge) : snareAge;
          bool tall = AGE > 8.;
          float c = tall ? p.x : p.y, a = tall ? .3 : .36, b = tall ? -.3 : -.12;
          float strip = c > a ? 0. : c > b ? 1. : 2., mine = floor((turns + strip) / 3.);
          id += mine * 4. + strip * 2.;
          edge = min(abs(c - a), abs(c - b));
          float slide = mod(turns + strip, 3.) < .5 ? exp(-age * 14.) * 3. : 0.;
          slide += (strip - 1.) * .28 * kick * (mod(kicks, 2.) * 2. - 1.) + .06 * (strip - 1.);
          slide *= mod(turns, 2.) * 2. - 1.;
          if (tall) p.y += slide; else p.x += slide;
        }
        q = into(p, view, s);
        px = 2. * view / s / res.y;
        open = mix(JAW, 1., smoothstep(.3, .85, f));
        sum = gullet(q, id - 1.);
        levels = 4;
      }
      // Duellists are set up here, the attacker last, on top.
      for (int n = 0; n < passes; n++) {
        if (passes > 1) {
          bool attack = n > 0;
          float i = attack ? who : 1. - who, dir = i * 2. - 1., fit = 1.75 / (attack ? 1. + 1.05 * jump : 1. - .3 * jump);
          vec2 at = vec2(dir * (attack ? .95 - 1.15 * jump : .95 + .25 * jump), attack ? 0. : -.1 * jump);
          q = turn(dir * (attack ? .28 : -.4) * jump) * ((p - at) * fit) + vec2(0, .3);
          id = floor(DEPTH) + i;
          gNext = floor(DEPTH) + 1. - i;
          gMood = attack ? 1. : -1.;
          gLid = attack ? 0. : jump;
          open = attack ? max(JAW * .7, jump) : JAW * .6;
          wide = attack ? 1. : WIDE;
          px = fit * 2. / res.y;
          levels = attack ? 2 : 1;
        }
        vec4 c = being(q, id, open, wide, px, levels);
        sum = sum * (1. - c.a) + c.rgb * mix(.13, 1.15, lit);
      }
      if (SHOT == 2.) sum = (sum + gStare * (1. - lit) * .5) * rim;
      if (SHOT == 4.) {
        // The tongue it will land on.
        vec2 t = p - vec2(0, -1.25 + .1 * bass);
        float td = length(t / vec2(1.5, .62)) - 1.;
        vec3 n = normalize(vec3(t.x * .7, 1. + t.y, .7) + .25 * snoise(p * vec2(16, 24)));
        vec3 tongue = gloss(n, vec3(.42, .004, .025), .9) * (.25 + .7 * kick) * (.3 + .7 * smoothstep(0., .03, abs(t.x)));
        sum = mix(sum, tongue, smoothstep(.01, -.01, td));
      }
      if (SHOT < 2.) {
        if (SHOT == 1.) sum = mix(sum * smoothstep(0., .05, edge - .006), vec3(1., .95, .85) * (.3 + kick), smoothstep(.009, .006, edge));
        // The other snares: beams as thick as arms, right across the room.
        // A sneeze ends in them, on the first beat of the drop.
        bool sneezed = ENTER == 1. && dropAge < 2.;
        float swing = sneezed ? dropAge * .2 : snareAge;
        float beam = sneezed ? exp(-dropAge * 1.3) : snare * step(.5, mod(snares, 2.)) * (1. - max(SLEEP, LID)) * (SHOT == 1. ? .7 : 1.);
        if (beam > .12) {
          meet(id, open, WIDE);
          sum *= 1. - .65 * beam;
          for (int i = 0; i < int(fEyes); i++) {
            float way = (rand(snares) > .5 ? 1. : -1.) * (float(i) == 1. ? -1. : 1.);
            float an = rand(vec2(snares, i)) * TAU + way * (swing * 9. - .8);
            vec2 to = vec2(cos(an), sin(an)), v = q - fEye[i];
            float along = dot(v, to), d = abs(dot(v, vec2(-to.y, to.x))), w = (.09 + .17 * max(along, 0.)) * beam;
            float on_ = smoothstep(-.1, .1, along);
            sum += on_ * (cIris * 5. * exp(-d / w) * (.8 + .2 * sin(along * 30. - time * 90.)) + 4. * smoothstep(w * .7, w * .3, d)) * beam;
            sum += cIris * 3. * exp(-length(v) / (.25 * beam + .01)) * beam;
          }
        }
      }
      // The bite.
      float gap = SHOT == 4. ? (1. - BITE) * (.44 + .22 * JAW) : 1. - BITE;
      if (gap < .8) {
        vec2 b = screen + .012 * snare * vec2(sin(time * 190.), cos(time * 163.));
        vec4 c = jaws(b, gap, floor(DEPTH) + 3., SHOT == 4. ? 1. - smoothstep(.5, 1., BITE) : 0.);
        // What it bit bursts.
        sum = mix(sum, c.rgb, c.a);
      }
      if (SHOT == 4. && snareAge > .035 && snareAge < .94) {
        float age = snareAge - .035;
        // It bursts all over the lens, and slides off the edges last.
        vec2 g = screen + vec2(0, age * .35) + snares * 5.;
        float in_ = .5 * snoise(g * 1.7) + .28 * snoise(g * vec2(5., 3.5)) + (length(screen * vec2(.8, 1.)) - 1.25) * .9 + 1.7 * exp(-age * 9.) - .75 * age;
        vec3 goo = coat(floor(DEPTH) - 1.);
        vec2 e = vec2(.02, 0);
        vec3 n = normalize(vec3(snoise(g * 2.6) - snoise((g + e) * 2.6), snoise(g * 2.6) - snoise((g + e.yx) * 2.6), .05 + .25 * smoothstep(0., .3, in_)));
        sum = mix(sum, gloss(n, goo, 1.2) + goo * .3, smoothstep(0., .02, in_));
      }
      // The dark before a drop: nothing but the eyes.
      if (HUSH > 0.) sum = mix(sum, gStare * smoothstep(.25, .3, HUSH), min(HUSH * 4., 1.));
      return vec4(sum, 1. - .25 * RUSH * (1. - BITE));
    }`,
  show: `
    vec3 show(vec2 uv, vec2 p) {
      vec2 at = uv;
      vec3 gone = vec3(0);
      float whole = 1.;
      // Bitten in half. The pieces slam about on the kicks, then fit again.
      if (ENTER == 2. && dropAge < 8.) {
        float open_ = .24 * (1. - exp(-dropAge * 9.)) * smoothstep(8., 6.5, dropAge) * (.55 + .6 * kick);
        float x = p.x * 3.2, jag = .5 * LEAN * p.x + .13 * (abs(fract(x) - .5) * 2. - .5) + .05 * (abs(fract(x * 2.7) - .5) * 2. - .5);
        float side = sign(p.y - jag);
        vec2 q = p - side * vec2(open_ * (mod(kicks, 2.) * 2. - 1.) * 1.3, open_);
        q = turn(side * open_ * .22) * q;
        x = q.x * 3.2;
        float was = q.y - .5 * LEAN * q.x - .13 * (abs(fract(x) - .5) * 2. - .5) - .05 * (abs(fract(x * 2.7) - .5) * 2. - .5);
        whole = smoothstep(0., .008, was * side);
        // Nothing behind it, and a hot line where it tore.
        gone = vec3(4., 3.4, 2.6) * smoothstep(.022, .0, abs(was)) * step(.01, open_);
        at = toUv(q);
      }
      // Sneezed on. Slime runs down the lens.
      if (ENTER == 1. && dropAge < 14.) for (float i = 1.; i < 3.; i++) {
        vec2 g = p * (.6 + i * .75) + vec2(i * 3.3, drops + dropAge * .03 * i);
        vec2 cell = floor(g), o = g - cell - .5 - (rand2(cell + i * 9.) - .5) * .4;
        o.y *= o.y > 0. ? .7 : 1.;
        o += .03 * sin(g.yx * 9. + i);
        float r = .24 * smoothstep(.35, 1., rand(cell + 31. * i)) * smoothstep(14., 7., dropAge) * smoothstep(0., .15, dropAge);
        float d = length(o) / max(r, 1e-3);
        if (d < 1. && r > .08) {
          at -= o * vec2(res.y / res.x, 1.) * (.35 + .6 * d * d);
          gone += vec3(.12, .3, .01) * d * d * d + vec3(1.2) * smoothstep(.35, .2, length(o / r - vec2(-.35, .3)));
        }
      }
      float cut_ = snare * snare;
      vec2 o = (at - .5) * (.002 + .035 * cut_ + .02 * RUSH);
      vec3 c = vec3(prev(at + o).r, prev(at).g, prev(at - o).b) + blur(at) * (.25 + .35 * kick + .3 * snare);
      // The logo, in one place: chewed, spat at the lens, or in the bubble.
      vec2 lp = vec2(0);
      mat3 spin = mat3(1);
      float big = 0., bite_ = 1.;
      vec2 bub = p - mix(vec2(.05 + .42 * BUBBLE, .02 - .2 * BUBBLE), vec2(0), smoothstep(.3, 1., BUBBLE));
      if (BUBBLE > .01 && HUSH <= 0.) {
        bub += .012 * BUBBLE * vec2(sin(atan(bub.y, bub.x) * 3. + time * 3.), cos(atan(bub.y, bub.x) * 2. + time * 4.));
        lp = bub; spin = turnY(.7 * sin(beat * PI / 8.)) * turnX(.2 * sin(time)); big = min(BUBBLE * .5, .8);
      } else if (LOGO > 1.) {
        float t = LOGO - 1.;
        lp = p + vec2(0, .35 * (1. - t)); spin = turnY(t * 5.) * turnX(t * 7.) * turnZ(t * 2.); big = .22 * exp(t * 3.4);
      } else if (LOGO > 0.) {
        float s;
        vec2 q = into(camera(p / (1. + .07 * kick)), 1.5, s);
        meet(floor(DEPTH), mix(JAW, 1., smoothstep(.3, .85, fract(DEPTH))), WIDE);
        q = nod() * q;
        buzz(q.x);
        // Wedged between the teeth, and squashed when they close.
        bite_ = smoothstep(.0, -.02, mouthD(q)) * (1. - BITE);
        lp = (q - vec2(.12 * sin(beat * PI * .5), (fU - fL) * .5)) * vec2(1, min(1.15 / max(fU + fL, .1), 2.5));
        spin = turnY(sin(beat * PI * .5) * 1.1) * turnZ(.5 * sin(beat * PI)); big = .5;
      }
      vec4 mark = vec4(0);
      if (big > 0. && bite_ > 0.) mark = logo(lp, spin, big, BUBBLE > .01 ? NEON : CHROME) * bite_;
      if (LOGO > 0. && BUBBLE <= .01) c = c * (1. - mark.a) + mark.rgb;
      c *= mix(.34 + 1.45 * kick + .45 * snare, .5, SLEEP);
      c = c * whole + gone * step(whole, .999) + gone * step(ENTER, 1.5);
      if (SLEEP > .01 && ENTER != 1. ) c *= mix(1., smoothstep(2.1, .3, length(p + vec2(.2, -.2))), SLEEP);
      // Asleep: a bubble with the logo in it, blown bigger by every breath.
      if (BUBBLE > .01 && HUSH <= 0.) {
        vec2 b = bub;
        float r = length(b) / BUBBLE;
        if (r < 1.) {
          vec3 n = vec3(b / BUBBLE, sqrt(1. - r * r));
          float film = snoise(n * 1.4 + vec3(0, time * .3, bassTime * .4));
          vec3 o = prev(toUv(p - n.xy * BUBBLE * .5 * r * r)) * .8;
          o = mix(o, mark.rgb * 1.2, mark.a) + brand(n.y) * .12 * exp(-max(logoNear, 0.) * 6.);
          o += acid(film * .6 + r * 1.6 + time * .1) * (.03 + .9 * pow(r, 5.)) * (.5 + 1.2 * mid);
          o += 1.6 * smoothstep(.95, .985, dot(n, normalize(vec3(-.5, .6, .7)))) + .4 * smoothstep(.97, .99, dot(n, normalize(vec3(.5, -.6, .6))));
          c = mix(c, o, smoothstep(1., .985, r));
        }
      }
      // Zs, two to a bar, while it is quiet enough to snore.
      if (SLEEP > .2) for (int i = 0; i < 3; i++) {
        float life = fract(beat / 6. + float(i) / 3.), z = .05 + .1 * life;
        vec2 q = turn(.3 * sin(beat * .8 + float(i) * 2.)) * (p - vec2(.75 + .35 * life + .08 * sin(life * 9.), .1 + .85 * life)) / z;
        float d = min(min(seg(q, vec2(-1, 1), vec2(1, 1)), seg(q, vec2(1, 1), vec2(-1, -1))), seg(q, vec2(-1, -1), vec2(1, -1)));
        c += ice(life + float(i) * .3) * (smoothstep(.24, .14, d) + .4 * exp(-d * 3.)) * SLEEP * smoothstep(0., .15, life) * smoothstep(1., .6, life) * (.5 + mid) * step(build, .5);
      }
      // The bubble bursts, on waking or at the start of the dark.
      float burst = max(WAKE * step(.02, WAKE), HUSH > 0. ? exp(-HUSH * 9.) : 0.);
      if (burst > .12 && ENTER == 0. && dropAge > 4.) {
        float a = atan(p.y, p.x), r = length(p), t = -log(burst);
        float ring = r - .25 - t * .5 - .2 * vnoise(vec2(cos(a), sin(a)) * 6. + drops * 7.);
        c += acid(a / TAU) * 4. * burst * glow(ring, .012) * step(.45, vnoise(vec2(a * 9., t)));
      }
      // The sneeze: the logo's bars, thrown at the lens four times.
      if (ENTER == 1. && dropAge < 4.) {
        float t = fract(dropAge), shotNo = floor(dropAge);
        for (float i = 0.; i < 4.; i++) {
          float grow = .07 * exp(t * (3.6 + .5 * rand(vec2(i, shotNo)))), an = (i + rand(vec2(shotNo, i))) * PI / 2.;
          vec2 q = turn(t * (rand(vec2(i, shotNo + 9.)) - .5) * 9. + LEAN) * (p - vec2(cos(an), sin(an)) * (grow - .07) * 1.1);
          vec2 half_ = vec2(.32, .09 * uBars[int(i)]) * grow;
          vec2 e = abs(q) - half_;
          float d = length(max(e, 0.)) + min(max(e.x, e.y), 0.) - .1 * grow, bevel = smoothstep(-.12 * grow, 0., d);
          vec3 n = normalize(vec3(sign(q.x) * step(e.y, e.x) * bevel, sign(q.y) * step(e.x, e.y) * bevel, .5) + vec3(q / half_ * .3, .3));
          c = mix(c, logoColor(i) * (.25 + max(dot(n, vec3(-.4, .7, .5)), 0.)) + min(logoEnv(reflect(vec3(0, 0, -1), n)), 2.5) * .45, smoothstep(.006, -.006, d));
        }
      }
      // Hits push size and colour, never to white: hold the hue.
      float top = max(c.r, max(c.g, c.b));
      if (top > .7) c *= (.7 + .55 * (1. - exp(-(top - .7) / .7))) / top;
      return c;
    }`,
  each: ({ signal: s }, mem) => {
    const dt = clamp(s.time - (mem.t ?? s.time), 0, 0.1);
    mem.t = s.time;
    const ease = (key: string, to: number, rate: number) =>
      (mem[key] =
        (mem[key] ?? to) +
        (to - (mem[key] ?? to)) * (1 - Math.exp(-dt * rate)));
    const kicked = s.kicks !== (mem.kicks ?? s.kicks),
      snared = s.snares !== (mem.snares ?? s.snares);
    mem.kicks = s.kicks;
    mem.snares = s.snares;
    const fresh = s.dropAge < 4;

    // Asleep half a second into a breakdown. A kick with the bass behind it
    // wakes it on the spot, and so does a drop.
    const drowsy = ease("drowsy", s.calm, 7);
    const asleep = mem.asleep ?? 0;
    if (
      fresh ||
      drowsy < 0.12 ||
      (kicked && s.calm < 0.45 && s.bass > 0.55) ||
      (s.calm < 0.3 && s.bass > 0.65)
    )
      mem.asleep = 0;
    else if (s.calm > 0.6 && drowsy > 0.5) mem.asleep = 1;
    if (asleep && !mem.asleep) mem.woke = s.beat;
    // Whoever has to sneeze needs a nose.
    const nod = !asleep && mem.asleep;
    const sinceWoke = s.beat - (mem.woke ?? -99);
    const enter = (s.drops + (fresh || s.dropAge < 32 ? 1 : 2)) % 3;
    const coming = mem.asleep && s.calm > 0.3 ? s.build / s.calm : 0;
    ease("tense", coming, mem.asleep ? 12 : 60);
    // The other two ways in start with it awake again, and up to something.
    const plot = enter ? clamp((mem.tense - 0.3) * 5) : 0;
    const sleep = ease("sleep", mem.asleep ? 1 - plot : 0, mem.asleep ? 7 : 60);
    const awake = 1 - sleep;
    // The last beat before the drop goes dark, once and never for long.
    if (s.due < 1 || (s.due === 99 && s.build > 0.84 && coming > 0.915))
      mem.hushed ??= s.beat;
    else if (!mem.asleep) delete mem.hushed;
    const dark = s.beat - (mem.hushed ?? 999);
    const hush = mem.asleep && dark >= 0 && dark < 1.8 ? dark + 0.01 : 0;

    // Which shot.
    const count = s.dropAge < 64 ? s.dropAge : s.beat;
    const act = s.phraseIndex % 3;
    const age = count % 16;
    let shot = ORDER[act][Math.floor((count % 64) / 16)];
    // Two decks taking turns fight it out.
    if (s.deck !== (mem.deck ?? s.deck) && s.beat - (mem.duel ?? -99) > 64)
      mem.duel = s.beat;
    mem.deck = s.deck;
    const fight = s.beat - (mem.duel ?? -99);
    if (fight < 16) shot = DUEL;
    else if (fight < 64 && shot === DUEL) shot = FALL;
    if (mem.asleep || s.calm > 0.3 || s.dropAge < 16 || sinceWoke < 4)
      shot = FALL;
    const cut = shot !== (mem.shot ?? shot);
    mem.shot = shot;

    // Down the throat. Kicks go part way, then all the way.
    mem.depth ??= 6;
    mem.z ??= 6;
    const next = Math.floor(mem.depth + 0.01) + 1;
    const beat = Math.floor(s.dropAge);
    const chomp =
      snared && !mem.asleep && (shot === FEAST || s.snares % 2 === 0);
    if (nod && enter === 1) mem.depth = mem.z = next + ((15 - (next % 9)) % 9);
    else if (chomp && (shot === FEAST || (shot === FALL && s.dropAge > 2)))
      mem.depth = mem.z = next;
    else if (cut) mem.depth = mem.z = next;
    else if (s.dropAge < 8 && (enter !== 1 || beat > 1)) {
      if (beat !== mem.dive) mem.depth = next;
    } else if (kicked && !mem.asleep && s.dropAge >= 8) {
      if (shot === FALL)
        mem.depth = mem.depth % 1 > 0.1 ? next : mem.depth + 0.28;
      if (shot === FEAST) mem.depth = Math.min(mem.depth + 0.22, next - 0.3);
    }
    if (shot === DUEL && age % 8 < (mem.age ?? 0) % 8) mem.depth = mem.z = next;
    mem.dive = beat;
    mem.age = age;
    // Start over before the count costs precision.
    if (mem.z > 900) {
      mem.z -= 900;
      mem.depth -= 900;
    }
    const before = mem.z;
    ease("z", mem.depth, 14);
    if (mem.depth - mem.z < 0.004) mem.z = mem.depth;

    // The jaw sings the bass line. A snare snaps it shut.
    const breath = 0.5 + 0.5 * Math.sin(s.beat * Math.PI * 0.25);
    const inhale =
      enter === 1
        ? 0.25 + 0.6 * mem.tense * (0.4 + 0.6 * s.phase)
        : 0.1 + 0.9 * mem.tense ** 2;
    const sing = clamp((s.bass - 0.3) / 0.6) ** 1.3;
    ease(
      "jaw",
      (mem.asleep
        ? plot * inhale + (1 - plot) * (0.02 + 0.09 * breath)
        : sing) * clamp((s.snareAge - 0.09) / 0.04, mem.asleep ? 1 : 0),
      s.snareAge < 0.09 ? 90 : 40,
    );
    ease("wide", sleep * 0.1 + awake * clamp((s.mid - 0.35) * 1.8), 20);
    const lid = enter === 1 && plot > 0 ? 1 : sleep;
    ease("lid", mem.asleep ? lid : 0, mem.asleep ? 12 : 70);
    // The sneeze is over on the hit: eyes wide open, lasers on.
    if (fresh) mem.lid = 0;
    // The bubble breathes and swells until it is the whole picture.
    ease(
      "bubble",
      mem.asleep && enter === 0
        ? 0.16 + 0.12 * breath + 1.5 * mem.tense ** 3
        : mem.asleep
          ? sleep * (0.16 + 0.12 * breath)
          : 0,
      mem.asleep ? 6 : 90,
    );
    if (hush || fresh) mem.bubble = 0;

    // Shut for two frames, then open on somebody else.
    let bite = 0;
    if (chomp && shot !== CHOIR && shot !== DUEL) mem.bit = s.time;
    const since = s.time - (mem.bit ?? -9);
    if (since < 0.6) bite = since < 0.045 ? 1 : Math.exp(-(since - 0.045) * 16);
    // Shots end in the dark behind the teeth, and one choir gets eaten.
    const last = Math.floor(count / 16) !== Math.floor((count + 4) / 16);
    if (!mem.asleep && s.dropAge > 16 && last) {
      if (shot === CHOIR && act === 1)
        bite = Math.max(bite, 0.3 + 0.12 * Math.floor(age - 12));
      if (age > 15.6) bite = Math.max(bite, (age - 15.6) / 0.25);
    }
    if (enter === 2) {
      if (mem.asleep) bite = Math.max(bite, 0.45 * plot * mem.tense ** 2);
      if (s.dropAge < 2) bite = Math.max(bite, 1.3 - s.dropAge * 1.6);
    }
    // Every other phrase it has the logo to chew on.
    const treat = s.phrase * 64 - 34;
    const logo =
      shot !== FALL || mem.asleep || treat < 0 || treat > 9
        ? 0
        : treat < 8
          ? 1
          : 1 + (treat - 8);
    return [
      ...[mem.z, mem.jaw, mem.wide, shot],
      ...[mem.asleep || s.dropAge < 8 ? 0 : (act + Math.floor(count / 16)) % 3],
      ...[sleep, mem.bubble, clamp((mem.z - before) * 8)],
      ...[clamp(bite), enter, mem.asleep ? mem.tense : 0, hush],
      ...[Math.exp(-sinceWoke * 1.6), logo, mem.lid, age],
    ];
  },
} satisfies Scene;
