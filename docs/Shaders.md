# Shader scenes

A shader scene draws the Stage picture on the GPU from the music. One scene is one file in `src/shader/scenes`. Its file name is its id, and it appears in **Visuals → Load layout → Live shaders** by itself. No list needs editing.

## Write one

```ts
// src/shader/scenes/ring-burst.ts
import type { Scene } from "../scene";

export default {
  name: "Ring burst",
  warp: `vec3 warp(vec2 uv, vec2 p) {
    p = turn(.02 * bass) * p * (.98 - .05 * kick);
    return prev(toUv(p)) * .94 - .002;
  }`,
  draw: `vec4 draw(vec2 uv, vec2 p) {
    float ring = glow(length(p) - .4 - .4 * spec(abs(uv.x - .5) * 2.), .01);
    return vec4(brand(kicks * .25) * ring * (.1 + 2. * kick), 0);
  }`,
  show: `vec3 show(vec2 uv, vec2 p) {
    vec4 mark = logo(p, turnY(beat * .4), .4 + .1 * kick, GLASS);
    vec3 c = prev(uv) + blur(uv) * (.5 + kick);
    return c * (1. - mark.a) + mark.rgb;
  }`,
} satisfies Scene;
```

Each picture goes through these steps, 60 times a second whatever the frame rate is:

1. `sim` (optional) updates a small second buffer that keeps state. Read it with `simAt(uv)`. Set `simSize`.
2. `warp` returns the last picture, moved and faded.
3. `draw` adds new light. It returns `vec4(rgb, a)`: `a = 0` adds, `a = 1` covers.
4. `show` makes the final picture from `prev(uv)` and `blur(uv)`. Nothing here feeds back.

`uv` runs 0 to 1. `p` is centred with y up, and 1 at the top edge. Colours are linear light, where 1 is white. Brighter values bloom and roll off to white. Light added every frame piles up: with a fade of .9 it settles at ten times what you add. `common` holds GLSL shared by the steps. `each(feed, mem)` runs in TypeScript once per picture and returns up to 16 numbers for `own[]`.

## What the music gives you

| Name | Meaning |
| --- | --- |
| `bass`, `mid`, `high` | Level now, 0 to 1 against this mix's own loud parts |
| `bassSlow`, `midSlow`, `highSlow` | The same over about a second |
| `bassTime`, `midTime`, `highTime` | Clocks that run faster with each band. Use these to move things; multiplying `time` by a level makes jumps |
| `kick`, `snare`, `hat` | 1 on the hit, then falling (130, 150 and 60 ms) |
| `kickAge`, `snareAge` | Seconds since the hit, for shockwaves |
| `kicks`, `snares`, `hats`, `drops` | Counts, for random seeds and taking turns |
| `calm` | 1 in a breakdown, held through a build; 0 with the bass in |
| `build` | 0 to 1 over the eight bars before the bass returns |
| `due` | Beats to a drop the waveform promises, from 8 down. Nothing played on the way cancels it. 99 when none is due |
| `drop`, `dropAge` | 1 as the bass returns, 0 after four bars; beats since |
| `energy`, `trend` | Loudness over two seconds, and whether it is rising |
| `beat`, `phase`, `bar`, `phrase`, `phraseIndex` | Beats played; position in the beat, the bar and 16 bars; which 16 bars |
| `deck`, `on`, `time` | Loudest deck from 0, whether anything plays, seconds |
| `spec(x)`, `specSlow(x)` | Spectrum, x from 0 (30 Hz) to 1 (16 kHz) |
| `wave(x)` | The last 21 ms of sound, -1 to 1 |
| `past(x, ago)` | The spectrum up to four seconds back, `ago` 0 to 1 |

Helpers: `snoise`, `fbm`, `vnoise`, `curl`, `rand`, `rand2`, `rand3`, `turn`, `turnX/Y/Z`, `kaleido`, `smin`, `box`, `seg`, `glow`, `hex`, `hsv`, `luma`, `waves`, `brand`, `fire`, `acid`, `ice`, `deckColor`. They are in `src/shader/glsl.ts`.

**The logo.** `logo(p, spin, size, material)` returns the Selecta mark as a lit solid, with coverage in `a`. Materials are `CHROME`, `GLASS`, `NEON` and `LACQUER`; it reflects the scene. Its bars bounce with the music. Afterwards `logoNear` holds the distance to it, for glows. To put it inside your own ray march, use `logoSdf`, `logoTrace`, `logoNormal` and `logoShade`.

**The Director.** Say where a new scene is at its best in `suits` in `src/shader/director.ts`: `drop`, `breakdown` or `steady`. A scene in `avoided` there plays only when the DJ picks its tile. A scene that leaves the screen starts from black when it returns, but `mem` is kept, so it can come back with another look. `src/shader/show.ts` holds the changes between scenes and the glitches.

**Drops.** `src/shader/show.ts` promises every scene the same frame: when a drop is due the last beat sinks, its end is black, and the hit lights the whole picture. Add your own wind-up and landing on top, timed with `due`.

Design at full intensity. **Limit flashing** works on the finished picture, and a scene never needs to know about it. Never show track titles.

## Test one

Cut the slices once. They stay in `work/`, outside git:

```
cargo build --release -p selecta-engine --example stage-sound
node Scripts/shader-slices.mjs <take folder> drop 35
node Scripts/shader-slices.mjs <take folder> full 1264
node Scripts/shader-slices.mjs <take folder> blend 485
```

Then render exact frames with sound:

```
node Scripts/shader-lab.mjs ring-burst                 all three slices, 1080p60
node Scripts/shader-lab.mjs ring-burst drop --limit    with Limit flashing on
node Scripts/shader-lab.mjs ring-burst full --from 4 --seconds 6 --size 1280x720
node Scripts/shader-lab.mjs auto drop --seed 2         the Director; the seed sets its order
node Scripts/shader-lab.mjs --play                     live in your browser
```

Each slice leaves `clip.mp4`, `sheet.png` (24 moments), `motion.png` (16 frames in a row from a kick) and `score.json` in `work/lab/<scene>/<slice>`. Look at both pictures before trusting a number.

The score says how closely brightness and motion follow the kick, drums, bass and highs (1 is perfect), how far brightness jumps on a kick against the clip's average (`pulse`), how a drop compares with the breakdown before it, the most large flashes in any second and the part of the picture that gets more than three, how far the screen jumps at each drop, and GPU time. Kick and snare times come from Selecta's own drum stems, not from the detector the scene uses.

If the graphics card is full, the lab falls back to another GPU or a slow software one and says so. `score.json` names the one it used.

## How it hears

The app sends sound to the Stage page about 30 times a second: a row of eight band levels for every 10.7 ms, a 64-band spectrum of the last 43 ms, and 21 ms of waveform. This is separate from the audio thread, which only copies samples it already had. A hit reaches the scene about 50 ms after it sounds.

`src/shader/signals.ts` finds hits with a small set of weights fitted to drum stems by `Scripts/shader-onsets.py`. Between 150 and 190 BPM the deck's beat grid helps tell a snare from a kick. While the headphone analyser is open the page gets no sound rows and works from the waveform instead.
