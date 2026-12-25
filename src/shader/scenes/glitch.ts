// Broken signal. A station shows one clean, bold picture. The snare breaks it,
// the wreck melts for a beat, and the kick sends a clean ring out from the
// middle that repairs it, so the next snare always has something to destroy.
// Only the close-up and the colour bars carry the logo.
import type { Scene } from "../scene";

// The programme, by picture: 0 mountains, 1 logo close-up, 2 eye, 3 colour
// bars, 4 a camera filming its own screen. A drop starts on the close-up.
const programme = [0, 1, 4, 2, 0, 1, 4, 3];
const looks = [0, 1, 2, 1];

export default {
  name: "Broken signal",
  simSize: [96, 54],
  common: `
    #define picture own[0]
    #define slip own[1]
    #define grid own[2]
    #define look own[3]
    #define shut own[4]
    #define fault own[5]
    #define turnNo own[6]
    #define sinceDrop own[7]
    #define giant own[8]
    #define seed own[9]
    #define frozen own[10]
    #define cutAge own[11]
    #define wall own[12]
    #define screens vec2(96, 54)
    // A breakdown, over at once when the drop lands.
    #define quiet (sinceDrop < 3. ? 0. : calm)
    const float SLAB = 0., SWAP = 1., FALL = 2., ACROSS = 3., MOSH = 4., PLAIN = 5.;
    vec3 ramp(float t, vec3 a, vec3 b, vec3 c, vec3 d) {
      t = clamp(t, 0., 1.) * 4.;
      return t < 1. ? a * t : t < 2. ? mix(a, b, t - 1.) : t < 3. ? mix(b, c, t - 2.) : mix(c, d, t - 3.);
    }
    // What the station is painted in, black to white.
    vec3 ink(float t) {
      return look < .5 ? ramp(t, hex(0x2a0070), hex(0xb0005c), hex(0xff6a00), hex(0xfff0d8))
        : look < 1.5 ? ramp(t, hex(0x2400a8), hex(0x0084ff), hex(0xc8ff28), hex(0xffffff))
        : ramp(t, hex(0x1020c0), hex(0xf00428), hex(0xff3c08), hex(0xfff0e0));
    }
    // Damage has a colour the picture never uses.
    vec3 wound(float t) {
      return look < .5 ? ramp(t, hex(0x003c20), hex(0x30d000), hex(0xc8ff28), hex(0xffffff))
        : look < 1.5 ? ramp(t, hex(0x500030), hex(0xff0050), hex(0xff6428), hex(0xffffff))
        : ramp(t, hex(0x004848), hex(0x00d0b0), hex(0xd0ff30), hex(0xffffff));
    }
    // One cell of the damage map: how far it jumps, life left (2 more on the
    // frame it breaks), and the snare that broke it with the kind of damage.
    vec4 cellAt(vec2 uv) { return texelFetch(uSim, ivec2(clamp(uv, 0., .9999) * screens), 0); }
    float kindOf(vec4 s) { return floor(fract(s.w) * 8. + .5); }
  `,
  sim: `
    vec4 sim(vec2 uv, vec2 p) {
      ivec2 at = ivec2(gl_FragCoord.xy);
      vec4 s = texelFetch(uSim, at, 0);
      vec2 cell = vec2(at);
      float now = mod(snares, 64.), kind = kindOf(s);
      bool struck = floor(s.w) != now && snareAge < .1;
      if (floor(s.w) != now) s.w = now + kind / 8.;
      if (s.z >= 2.) s.z -= 2.;
      s.z = max(0., s.z - (kind == FALL || kind == ACROSS ? .042 : .05));
      s.xy *= .22;
      // Dying damage goes out in hard blocks.
      if (s.z < .4 && rand(floor(cell / 2.) + snares) > s.z * 2.5 + .3) s.z = 0.;
      // Kick: a clean ring covers the screen within six frames.
      if (kickAge < .15 && length(p) < kickAge * 21.) s.z = 0.;
      if (sinceDrop < .1) s.z = 0.;
      if (struck) {
        float loud = 1. - quiet, hits = 0.;
        kind = -1.;
        if (giant > .5) {
          // After a drop the picture tears into four slabs, still readable.
          float lean = uv.y * 4. + (uv.x - .5) * 1.1 * (rand(snares) - .5) + rand(snares + 5.) * .5;
          float band = floor(lean);
          kind = mod(band + snares, 3.) < 1. ? SWAP : PLAIN;
          s.xy = vec2((mod(band + snares, 2.) * 2. - 1.) * (.12 + .16 * rand(band + snares * 9.)), 0);
        } else {
          // Large slabs first; small ones join as the phrase goes on.
          float count = fault < .5 ? 3. + turnNo : fault < 1.5 ? 2. + .5 * turnNo : 1.;
          count = grid > 1.5 ? 0. : mix(count, 1., quiet);
          for (float i = 0.; i < 7.; i++) {
            if (i >= count) break;
            vec3 a = rand3(vec3(i, snares, 1)), b = rand3(vec3(i, snares, 2));
            vec2 half_ = i < 3. ? vec2(.12, .1) + vec2(.1, .1) * a.xy : vec2(.05, .03) + vec2(.08, .05) * a.xy;
            vec2 mid_ = vec2(.12, .15) + vec2(.76, .7) * b.xy;
            // Slabs sit on the 80 pixel grid of the codec.
            if (all(lessThan(abs(floor(cell / 4.) * 4. + 2. - mid_ * screens), half_ * screens))) {
              s.xy = vec2((b.z < .5 ? -1. : 1.) * (.2 + .2 * a.z), i < 3. ? 0. : .15 * (a.y - .5));
              kind = fault < .5 ? (i < 1. ? SLAB : i < 3. ? MOSH : SWAP) : (a.z < .5 ? SLAB : SWAP);
            }
          }
          // Every second snare sorts a few long strips.
          if (fault < 1.5 && grid < 1.5 && mod(turnNo, 2.) > .5 && quiet < .5) for (float i = 0.; i < 2.; i++) {
            vec3 a = rand3(vec3(i, snares, 3));
            bool falls = fault < .5;
            float along = falls ? cell.x / 96. : cell.y / 54., over = falls ? uv.y : uv.x;
            if (abs(along - a.x) < .03 + .05 * a.y && abs(over - .5 - (a.z - .5) * .5) < .42) {
              kind = falls ? FALL : ACROSS;
              s.xy = vec2(0);
            }
          }
        }
        if (kind >= 0.) s.z = 2. + mix(1., .6, quiet);
        else kind = kindOf(s);
        s.w = now + kind / 8.;
      }
      // A new programme: the old one hangs on in blocks for a moment.
      if (cutAge < .001 && s.z <= 0. && quiet < .5) {
        s = vec4(0, 0, 2. + .25 + .6 * rand(floor(cell / vec2(8, 6)) + seed), now + MOSH / 8.);
      }
      return s;
    }`,
  warp: `
    vec3 hold(ivec2 at) { return texelFetch(uPrev, clamp(at, ivec2(0), ivec2(res) - 1), 0).rgb; }
    // Sorted pixels: every thread finds the brightest and darkest light in its
    // run and lays them out in order.
    vec3 sorted(bool falls) {
      float px = res.y / 1080.;
      vec2 at = gl_FragCoord.xy;
      float across = floor((falls ? at.x : at.y) / (4. * px)), along = falls ? res.y - at.y : at.x;
      float size = (120. + 520. * pow(rand(vec2(floor(across / 5.), snares)), 2.)) * px;
      float shift = rand(vec2(floor(across / 5.), snares + 9.)) * size + 14. * px * rand(vec2(across, 4));
      float run = floor((along + shift) / size), t = fract((along + shift) / size);
      vec3 hi = vec3(0), lo = vec3(9);
      for (float i = 0.; i < 8.; i++) {
        float d = clamp((run + (i + .5) / 8.) * size - shift, 0., (falls ? res.y : res.x) - 1.);
        vec3 c = hold(ivec2(falls ? vec2(across * 4. * px, res.y - d) : vec2(d, across * 4. * px)));
        if (luma(c) > luma(hi)) hi = c;
        if (luma(c) < luma(lo)) lo = c;
      }
      return mix(hi, lo, smoothstep(0., 1., t));
    }
    vec3 warp(vec2 uv, vec2 p) {
      vec4 s = cellAt(uv);
      ivec2 at = ivec2(gl_FragCoord.xy);
      float kind = kindOf(s);
      if (s.z <= 0. || shut > 0. || frozen > 0.) return hold(at);
      if (s.z >= 2.) {
        if (kind == FALL || kind == ACROSS) return sorted(kind == FALL);
        vec3 a = prev(fract(uv - s.xy));
        return kind == SLAB ? wound(.1 + sqrt(luma(a)) * .85) : kind == SWAP ? a.brg : a;
      }
      vec2 v = s.xy * res;
      if (kind == MOSH) {
        // Macroblocks carry old light along with the new picture's motion.
        vec2 block = floor(uv * vec2(30, 17)), c = (block + .5) / vec2(30, 17) * 2. - 1.;
        vec3 h = rand3(vec3(block, snares));
        v += (c * 10. + vec2(c.y, -c.x) * 16. * (mod(snares, 2.) * 2. - 1.)) * floor(h.x * 3.) * res.y / 1080. * (.4 + mid);
      }
      vec3 a = hold(at - ivec2(round(v)));
      return max(a * (kind == PLAIN || kind == MOSH ? .99 : .97) - .001, 0.);
    }`,
  draw: `
    // The logo in black glass, lit by two lamps and a rim in the station's ink.
    vec3 withLogo(vec3 c, vec2 p, mat3 spin, float size, float hit) {
      mat3 back = transpose(spin);
      vec3 eye = back * vec3(0, 0, 5), dir = back * normalize(vec3(p / size, -5));
      float t = logoTrace(eye, dir);
      if (t < 0.) return c * smoothstep(0., .12, logoNear);
      vec3 at = eye + dir * t, n = logoNormal(at), m = spin * reflect(dir, n);
      float rim = pow(1. - max(dot(n, -dir), 0.), 3.);
      // Bars of light sweep the faces, one per beat and one on the mids.
      float sweep = m.x + m.y * .7 + dot(at, vec3(.5, .8, .4));
      float lamp = smoothstep(.16, 0., abs(fract(sweep * .45 - beat * .25) - .5));
      float slow = smoothstep(.45, 0., abs(fract(sweep * .3 + midTime * .3) - .5));
      return logoColor(logoBar) * (.07 + (.14 + 1. * hit) * max(dot(spin * n, vec3(-.4, .5, .77)), 0.))
        + ink(1.) * lamp * lamp * 1.3 + ink(.5) * slow * slow * .55 + ink(.75) * rim * 1.5;
    }
    // Colour bars that are also the spectrum.
    vec3 card(vec2 p, float hit) {
      float x = p.x * .28 + .5, i = floor(x * 10.), f = abs(fract(x * 10.) - .5);
      float level = spec(abs(i - 4.5) / 5.2 + .02), side = mod(i + seed, 2.) * 2. - 1.;
      float tall = (p.y * side + 1.) * .5, top = .15 + .95 * level;
      vec3 c = ink(.25 + .55 * rand(vec2(i, seed))) * step(tall, top) * step(f, .46) * (.03 + pow(tall / top, 3.) * 1.2);
      c += ink(1.) * step(abs(tall - top), .012) * step(f, .46);
      return withLogo(c, p, turnY(.6 * sin(beat * PI / 8.)), .7 + .12 * hit, hit);
    }
    // The last seconds of sound as mountains. Every second visit is a canyon.
    vec3 hills(vec2 p, float hit) {
      bool canyon = mod(floor(seed / 4.), 2.) > .5;
      vec3 c = ink(.35) * .22 * smoothstep(-.6, 1., p.y);
      if (canyon) c = ink(.4) * .5 * exp(-abs(p.y) * 5.) * (.4 + hit);
      // A sun, or the light at the end, with the spectrum for its edge.
      vec2 o = p - vec2(0, canyon ? 0. : .4);
      float around = abs(atan(o.x, o.y)) / PI, R = .36 + .1 * hit + .42 * spec(.03 + .8 * around), sun = length(o) - R;
      c += ink(.8) * smoothstep(.01, -.01, sun) * (.35 + hit) * step(.3, fract(o.y * 9. - beat * .5) + .5 * step(0., o.y)) + ink(.6) * .5 * exp(-max(sun, 0.) * 6.) * (.4 + hit);
      vec2 q = canyon ? vec2(p.x, -abs(p.y) - .22) : p;
      for (float i = 0.; i < 13.; i++) {
        float far = i / 12., y = -1.05 + 1.2 * far;
        float wide = abs(q.x) * mix(.42, .62, far);
        float d = q.y - y - .55 * past(wide, far * .3) * (1. - .4 * far) * smoothstep(1.9, .2, abs(q.x));
        if (d < 0.) return ink(.95 - .5 * far) * (exp(d * 60.) * (1.2 + hit) + .3 * exp(d * 9.) * ink(.4));
      }
      return c;
    }
    // So close to the logo that it is only light and edges. On a drop it
    // starts further back, square on, so everyone reads it.
    vec3 macro(vec2 p, float hit) {
      float slam = 1. - smoothstep(1.3, 2.2, sinceDrop);
      float a = p.x * .8 + p.y * .5 + .2 * sin(p.y * 3. + midTime);
      vec3 c = ink(.25 + .5 * fract(a * 1.5 - beat * .25)) * smoothstep(.5, .1, abs(fract(a * 1.5 - beat * .25) - .5)) * (.2 + .6 * hit) * (1. - .9 * slam);
      vec2 q = p + vec2(sin(seed * 2.4), cos(seed * 1.7)) * .5 * (1. - slam);
      float size = mix(1.5, .8 + 1.2 * exp(-sinceDrop * 16.), slam) + .2 * hit * (1. - .5 * slam);
      hit = max(hit, slam * .8);
      return withLogo(c, q, turnY(mix(.7 * sin(midTime * .5 + seed), .35 * sin(beat * PI / 4.), slam)) * turnX(.5 - .45 * slam), size, hit);
    }
    // An eye that hears: its iris is the spectrum and it looks round on kicks.
    // It leans in all the while, until the pupil swallows the picture.
    vec3 watcher(vec2 p, float hit) {
      float near_ = exp(-.3 * min(cutAge, 6.) - .12 * hit);
      p *= near_;
      vec2 last_ = rand2(vec2(floor((kicks - 1.) / 2.), 9)), next_ = rand2(vec2(floor(kicks / 2.), 9));
      vec2 gaze = near_ * (mix(last_, next_, smoothstep(0., .07, kickAge)) - .5) * vec2(1.1, .35);
      float bow = 1. - p.x * p.x / 2.9, open = .8 + .25 * hit;
      float d = max(p.y - .85 * bow * open, -p.y - .7 * bow * open);
      if (d > 0.) {
        float ring = d * 7. - midTime * .8, line = abs(fract(ring) - .5);
        float heard_ = past(clamp(abs(p.x) * .45, 0., 1.), min(d * .5, .9));
        return ink(.3 + .5 * heard_) * smoothstep(.05 + .3 * heard_, .0, line) * (.25 + 1.3 * heard_) * exp(-d * .7) + ink(.9) * exp(-d * 45.) * (.6 + hit);
      }
      vec2 q = p - gaze;
      float r = length(q), a = abs(atan(q.x, -q.y)) / PI, rim = .6;
      vec3 c = ink(.22) * (.25 + .3 * smoothstep(-.5, 0., d)) + ink(.45) * .5 * smoothstep(.62, .75, vnoise(vec2(a * 40., r * 5. + 9.))) * smoothstep(.5, 1.6, r);
      if (r < rim) {
        float fibre = .5 * vnoise(vec2(a * 70., r * 4. - bassTime)) + .5 * vnoise(vec2(a * 25., r * 9. - bassTime * 2.));
        float level = spec(a * .9 + .03), hole = .27 + .09 * bass;
        float up = (r - hole) / (rim - hole);
        c = ink(.2 + .5 * fibre * (1.1 - up * .4)) * (.12 + 1.6 * fibre * fibre) * (.5 + .7 * hit);
        c += ink(.5 + .3 * level) * smoothstep(.03, -.03, up - level * .95) * (.25 + fibre) * .9;
        c *= smoothstep(1., .86, up);
        if (r < hole) {
          // Inside is a well of the last seconds of sound.
          float deep = log(hole / max(r, .002)) * .55, twist = abs(fract(a * 3. + deep * .4 - midTime * .15) - .5) * 2.;
          float heard_ = past(.04 + .8 * twist, min(deep * .5, .95));
          c = ink(.25 + .7 * heard_) * heard_ * heard_ * (1.1 + hit) * step(.25, fract(deep * 4. + bassTime * .8)) * exp(-deep * .35);
        }
        c += ink(1.) * smoothstep(.012, 0., abs(r - hole)) * (.5 + hit);
      }
      c += vec3(1.6) * smoothstep(.075, .06, length((q - vec2(-.2, .26)) * vec2(1, 1.5)));
      return c * smoothstep(0., -.25, d + .04);
    }
    // The camera sees its own screen, so every wound is there again, smaller.
    vec3 camera(vec2 p, float hit) {
      vec2 q = turn(.22 * sin(beat * PI / 16.) + .5 * snare * (mod(snares, 2.) - .5)) * p / (.8 + .1 * hit);
      vec2 edge = abs(q) - vec2(res.x / res.y, 1.);
      float d = max(edge.x, edge.y);
      vec3 c = d < 0. ? prev(toUv(q)) * .93 : ink(.4 + .3 * sin(beat * PI / 4. + p.x)) * exp(-d * 9.) * (.4 + hit);
      c += ink(.2 + .8 * fract(beat / 8.)) * glow(d, .008) * (.6 + hit);
      // What it films: a ring of the sound itself.
      float ring = length(p) - .34 - .1 * hit - .22 * wave(abs(atan(p.x, p.y)) / PI);
      return c + ink(.9) * smoothstep(.022, .004, abs(ring)) * (.8 + 2. * hit) + ink(.5) * glow(ring, .02) * hit;
    }
    vec3 station(vec2 p, float which) {
      float hit = kick;
      return which < .5 ? hills(p, hit) : which < 1.5 ? macro(p, hit) : which < 2.5 ? watcher(p, hit) : which < 3.5 ? card(p, hit) : camera(p, hit);
    }
    vec4 draw(vec2 uv, vec2 p) {
      if (shut > 0. || frozen > 0.) return vec4(0);
      if (sinceDrop < .045) {
        float i = floor(uv.x * 7.);
        return vec4(i < 1. ? vec3(1.2) : i > 5. ? wound(.75) : ink(.95 - i * .13), 1);
      }
      // The build stutters: frames are held, twice as often each quarter.
      if (quiet > .4 && build > .25 && fract(beat * exp2(floor(build * 4.) - 1.)) > .3) return vec4(0);
      if (cellAt(uv).z > 0.) return vec4(0);
      float n = max(grid, wall);
      if (n > 1.5) {
        vec2 tile = floor(uv * n), q = fract(uv * n);
        float no = tile.x + tile.y * n;
        // A wall of screens, each late by its own amount, until a kick.
        if (grid < 1.5) {
          if (kickAge < .15 && length(p) < kickAge * 21.) return vec4(station(p, picture), 1);
          float late = 2. + floor(rand(vec2(no, seed)) * 7.);
          if (snareAge > .02 && mod(floor(time * 60.) + no * 3., late) > .5) return vec4(0);
          vec2 border = min(q, 1. - q) * res / n;
          if (min(border.x, border.y) < 4.) return vec4(0, 0, 0, 1);
          float other = rand(vec2(no, snares)) < .45 ? picture : floor(rand(vec2(no, snares + 3.)) * 4.);
          return vec4(station((q * 2. - 1.) * vec2(res.x / res.y, 1), other), 1);
        }
        // Fill: the picture shatters into itself, some of it burnt.
        vec2 at = (q * 2. - 1.) * vec2(res.x / res.y, 1);
        float no2 = rand(vec2(no, kicks + snares * 7. + floor(beat)));
        vec3 c = picture > .5 && picture < 1.5 ? withLogo(ink(.2) * .3, at, turnY((no2 - .5) * 1.6), .8, kick) : station(at, picture);
        return vec4(no2 < (quiet < .5 ? .3 : grid > 3.5 ? .2 : 0.) ? wound(.7 - min(sqrt(luma(c)), 1.) * .75) * 1.3 : c, 1);
      }
      return vec4(station(p, picture) * mix(1., .45 + .5 * build, quiet), 1);
    }`,
  show: `
    vec3 show(vec2 uv, vec2 p) {
      vec4 s = cellAt(uv);
      float loud = 1. - quiet;
      // The kick punches in, knocks the lines sideways and sends its ring out.
      float down = 1. - uv.y - kickAge * 2.8;
      float bend = down < 0. && sinceDrop > .4 ? exp(down * 5.) * kick * .13 * (mod(kicks, 2.) * 2. - 1.) : 0.;
      float front = length(p) - kickAge * 21.;
      if (sinceDrop < .045) return prev(uv);
      vec2 at = (uv - .5) * (1. - .07 * kick) + .5 + vec2(bend, 0);
      at -= normalize(p + 1e-4) * exp(-front * front * 30.) * .03 * loud * step(kickAge, .15);
      // The picture slips its frame and rolls once round after the snare.
      float black = 0.;
      bool flying = fault > .5 && fault < 1.5 && giant < .5 && loud > .5;
      if (flying && mod(turnNo, 2.) > .5 && snareAge < .33) {
        float y = at.y + pow(1. - snareAge / .33, 3.);
        black = step(fract(y), .07);
        at.y = fract(y);
      }
      // One line of the scan slips on each hat.
      float band = floor(uv.y * 22.), slot = floor(rand(hats) * 22.);
      bool scan = band == slot && hat > .2 && min(kickAge, snareAge) > .1;
      if (scan) at.x = fract(floor(at.x * 24.) / 24. + fract(at.x * 24.) / 24. * .3 + (rand(hats + 5.) - .5) * .6);
      // A held frame jumps closer on every quarter of the beat.
      if (frozen > 0.) at = (at - .5) / (1. + .45 * (frozen - 1.)) + .5;
      // Colour channels fly apart, then snap back in two jumps.
      float apart = flying ? (snareAge < .07 ? 1. : snareAge < .14 ? .4 : snareAge < .2 ? .12 : 0.) * (.07 + .03 * turnNo) : .012 * snare;
      vec2 way = (flying ? turn(snares * 2.4) * vec2(1, 0) : vec2(1, 0)) * (apart + .0012 + .0025 * high + abs(bend) * .15) * loud;
      vec3 c = vec3(prev(at + way).r, prev(at).g, prev(at - way).b);
      // Highs run along the edges of whatever is on screen.
      vec2 px = 1.5 / res;
      vec3 edge = abs(prev(at + px) - prev(at - px));
      c += edge * high * 1.2 * loud;
      if (scan) c = c * 1.8 + ink(.6) * .04;
      c = c * (.62 + .75 * kick) * (1. - black) + blur(at) * (.3 + .35 * kick);
      // Three frames of negative where the snare landed. The fourth snare of
      // a phrase turns everything.
      if (snareAge < .055 && loud > .5 && (s.z > .75 || turnNo > 2.5))
        c = wound((1. - min(sqrt(luma(c)) * 1.3, 1.)) * (snareAge < .025 ? .97 : .7)) * 1.5;
      if (sinceDrop > .045 && sinceDrop < .5) c *= 1. + 1.2 * exp(-sinceDrop * 10.);
      // Breakdown: worn tape. Colour comes back in blocks as the build climbs.
      float worn = quiet * (rand(floor(uv * vec2(16, 9)) + 40.) < build * build * 1.1 ? .15 : 1.);
      if (quiet > .01) {
        float y = uv.y * 540., drift = snoise(vec2(uv.y * 2., time * .4));
        vec2 w = vec2(uv.x, fract(uv.y + slip)) + vec2(drift * drift * drift * .05 + .003 * snoise(vec2(y * .1, time * 3.)), 0) * quiet;
        vec3 late = blur(w - vec2(.012, 0)) * 1.5;
        vec3 tape = vec3(luma(prev(w))) + (late - luma(late)) * .8;
        float smear = smoothstep(.12, 0., abs(fract(uv.y + time * .11) - .5));
        float line = floor(y / 4.), now = floor(time * 24.);
        float x = uv.x * 26. + rand(vec2(line, now)) * 26.;
        float burst = pow(rand(vec2(line, now + 9.)), 5.) * (.05 + .5 * smear * smear) * (.4 + high);
        float streak = step(1. - burst, rand(vec2(floor(x) + line * 31., now))) * pow(1. - fract(x), 3.);
        tape += vec3(.7, .8, .9) * streak * (.3 + high);
        vec3 back_ = worn < quiet * .5 ? prev(w) * (.9 + bass) : c;
        c = mix(back_, max(tape, 0.) * (.7 + .3 * sin(y * PI * .5)) * (.75 + .6 * bass), worn);
      }
      // Before a drop the tube shuts down to a line, a dot, then nothing.
      if (shut > 0.) {
        float fall = clamp(shut / .7, 0., 1.), open = max(.004, pow(1. - fall, 3.));
        float wide = 1. - smoothstep(.8, 1.15, shut);
        vec2 q = vec2(uv.x, (uv.y - .5) / open + .5);
        c = abs(uv.y - .5) < open * .5 ? prev(q) * (1. + 2. * fall) + vec3(.7, .85, 1) * 2. * pow(fall, 5.) : vec3(0);
        c += vec3(.35, .55, 1) * glow(p.y, .012) * fall * 1.5;
        c *= smoothstep(wide * 1.8 + .01, wide * 1.7, abs(p.x)) * step(.01, wide);
      }
      return c;
    }`,
  each: ({ signal: s }, mem) => {
    mem.snares ??= s.snares;
    mem.hits ??= s.kicks + s.snares;
    mem.drops ??= s.drops;
    mem.since ??= s.beat;
    mem.seed ??= 0;
    mem.look ??= looks[s.phraseIndex % 4];
    mem.turn ??= 0;
    mem.dropped ??= -99;
    mem.cut ??= -99;
    mem.grid ??= 0;
    const hits = s.kicks + s.snares,
      struck = hits !== mem.hits;
    // Three hits inside a beat are a fill, and each one cuts the grid finer.
    // Busy breaks do that all the time, so it rests for two bars after.
    if (struck) {
      const quick = s.time - (mem.hit1 ?? -9) < 0.37;
      const ago = s.beat - (mem.fill ?? -99);
      if (quick && (ago > 8 || ago < 0)) mem.fill = s.beat;
      mem.grid =
        quick && s.beat - (mem.fill ?? -99) < 1.5
          ? Math.min(5, Math.max(2, mem.grid + 1))
          : 0;
      mem.hit1 = mem.hit0 ?? -9;
      mem.hit0 = s.time;
    } else if (s.time - (mem.hit0 ?? -9) > 0.16) mem.grid = 0;
    if (s.snares !== mem.snares) mem.turn = (mem.turn + 1) % 4;
    // A new programme every four bars, on the snare. Nothing hits in a
    // breakdown, so there it changes by itself.
    const aired = Math.abs(s.beat - mem.since);
    if (aired > 24 || (aired > 14.5 && s.snares !== mem.snares)) {
      mem.seed = (mem.seed + 1) % 480;
      mem.since = s.beat;
      mem.cut = s.time;
      mem.look = looks[(s.phraseIndex + s.drops) % 4];
    }
    if (s.drops !== mem.drops) {
      mem.seed = Math.ceil(mem.seed / 4) * 4 + 1; // the close-up
      mem.since = s.beat;
      mem.dropped = s.time;
      mem.armed = 0;
      mem.turn = 0;
      mem.grid = 0;
      mem.look = looks[(s.phraseIndex + s.drops) % 4];
    }
    mem.snares = s.snares;
    mem.hits = hits;
    mem.drops = s.drops;
    // The tube shuts over the last two beats before a drop we can see coming.
    // Bass that never arrives switches it back on.
    if (!mem.armed && s.calm > 0.7 && s.build / s.calm > 0.87 && s.bar >= 0.5)
      mem.armed = s.beat - (s.bar - 0.5) * 4;
    let shut = mem.armed ? Math.max(0.01, s.beat - mem.armed) : 0;
    if (shut > 2.7 || s.calm < 0.4) shut = 0;
    if (shut === 0 && s.build < 0.5) mem.armed = 0;
    const since = s.time - mem.dropped,
      calm = s.calm > 0.5;
    // The last beat of every eight bars freezes and jumps closer.
    const left = 32 - ((s.phrase * 64) % 32);
    const frozen =
      !calm && s.phrase > 0 && left <= 1 && since > 3
        ? 1 + Math.floor((1 - left) * 4)
        : 0;
    const fault = mem.seed % 3,
      near = calm ? s.build / s.calm : 0; // how close the drop is
    const slip =
      s.calm *
      s.build ** 2 *
      (1 - ((s.beat * (s.build > 0.7 ? 2 : 1)) % 1)) ** 4;
    return [
      programme[mem.seed % programme.length],
      slip,
      calm ? (near > 0.8 ? 4 : near > 0.7 ? 3 : near > 0.55 ? 2 : 0) : mem.grid,
      mem.look,
      shut,
      fault,
      mem.turn,
      since,
      since < 2.8 ? 1 : 0,
      mem.seed,
      frozen,
      s.time - mem.cut,
      !calm &&
      since > 3 &&
      fault === 2 &&
      // Short, none, long, very short: a wall every beat is wallpaper.
      s.snareAge < [0.2, 0, 0.6, 0.1][mem.turn] &&
      (s.kickAge > s.snareAge || s.kickAge < 0.12)
        ? [2, 0, 3, 5][mem.turn]
        : 0,
    ];
  },
} satisfies Scene;
