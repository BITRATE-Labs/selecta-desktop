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

| Name                                            | Meaning                                                                                                                                               |
| ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bass`, `mid`, `high`                           | Level now, 0 to 1 against this mix's own loud parts                                                                                                   |
| `bassSlow`, `midSlow`, `highSlow`               | The same over about a second                                                                                                                          |
| `bassTime`, `midTime`, `highTime`               | Clocks that run faster with each band. Use these to move things; multiplying `time` by a level makes jumps                                            |
| `kick`, `snare`, `hat`                          | 1 on the hit, then falling (130, 150 and 60 ms)                                                                                                       |
| `kickAge`, `snareAge`                           | Seconds since the hit, for shockwaves                                                                                                                 |
| `kicks`, `snares`, `hats`, `drops`              | Counts, for random seeds and taking turns                                                                                                             |
| `calm`                                          | 1 in a breakdown, held through a build; 0 with the bass in                                                                                            |
| `quiet` (TypeScript)                            | In a breakdown, yes or no. Use this for choices: `calm` wavers, this does not                                                                         |
| `build`                                         | 0 to 1 over the eight bars before the bass returns                                                                                                    |
| `due`                                           | Beats to a drop the waveform promises and the room will hear, on whichever deck, from 8 down. 99 when none is due, or when the DJ calls it off        |
| `punch` (TypeScript)                            | How hard that drop hits, 0.35 to 1. 1 when the bass comes back; less when another deck's bass plays on through it, or while its own bass is still cut |
| `twin` (TypeScript)                             | Another deck drops on the same beat: a double is coming                                                                                               |
| `hush` (TypeScript)                             | Every fader is down and the drop is still on its way                                                                                                  |
| `dueSec`                                        | Seconds to the first drop of a track that is coming in, from any distance and at its real speed. 99 when there is none                                |
| `share`                                         | How much of the mix the incoming track is, 0 to 1. 0 with nobody coming in                                                                            |
| `tint(t)`                                       | The colours of what the room hears; `t` loops through a track's two. The incoming track seeps in with `share` and takes over on its drop              |
| `tintNow(t)`, `tintNext(t)`                     | The same for one track: the one that has the room, and the one coming in                                                                              |
| `drop`, `dropAge`                               | 1 as the bass returns, 0 after four bars; beats since                                                                                                 |
| `energy`, `trend`                               | Loudness over two seconds, and whether it is rising                                                                                                   |
| `beat`, `phase`, `bar`, `phrase`, `phraseIndex` | Beats played; position in the beat, the bar and 16 bars; which 16 bars                                                                                |
| `deck`, `on`, `time`                            | Loudest deck from 0, whether anything plays, seconds                                                                                                  |
| `spec(x)`, `specSlow(x)`                        | Spectrum, x from 0 (30 Hz) to 1 (16 kHz)                                                                                                              |
| `wave(x)`                                       | The last 21 ms of sound, -1 to 1                                                                                                                      |
| `past(x, ago)`                                  | The spectrum up to four seconds back, `ago` 0 to 1                                                                                                    |

Helpers: `snoise`, `fbm`, `vnoise`, `curl`, `rand`, `rand2`, `rand3`, `turn`, `turnX/Y/Z`, `kaleido`, `smin`, `box`, `seg`, `glow`, `hex`, `hsv`, `luma`, `waves`, `brand`, `fire`, `acid`, `ice`, `deckColor`. They are in `src/shader/glsl.ts`.

**The logo.** `logo(p, spin, size, material)` returns the logo as a lit solid, with coverage in `a`. Materials are `BRAND` (its own colours, flat and lit from inside), `CHROME`, `GLASS`, `NEON` and `LACQUER`. Its bars or pieces bounce with the music. Afterwards `logoNear` holds the distance to it. To put it inside your own ray march, use `logoSdf`, `logoTrace`, `logoNormal` and `logoShade`. For flat work use `logoFlat(p)`, the distance to its outline.

It is the Selecta mark or the DJ's own logo, and a scene must work with both:

| Name                     | Use                                                                                                                 |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------- |
| `logoFit(w, h)`          | The scale at which it is at most `2w` wide and `2h` high. Wordmarks are wide.                                       |
| `logoHalf`               | Half its width and height                                                                                           |
| `logoAim`                | The middle of its widest part, to fly into                                                                          |
| `logoPaint(p)`           | Its colour at that point, after `logoSdf` or `logoFlat`                                                             |
| `brand(t)`, `uInk[0..3]` | Four colours of light: Selecta's, or the ones the DJ's logo uses most                                               |
| `ownDetail(p)`           | 1 on what stands out inside the DJ's logo, such as letters on a plate. Draw it, or a name may lose half its letters |
| `OWN`                    | True with the DJ's logo, where the shape has to be built another way                                                |

Show its colours when the mark is whole or is the only light. When it is cropped or broken, let the material speak. `BONE`, `ALARM` and `ACID` are the set's other three colours. Everything that leans, leans by `LEAN`, the slant of the bars.

**One logo that travels.** Off for now, with **Grow**, **Wipe** and the choice of the DJ's own logo in Visuals: `TRAVELS` in `src/shader/director.ts` turns them on. Without it a scene that uses `bodyAt` has the logo still in the middle. `src/shader/body.ts` owns the logo that lies over the picture. It has a place, a size, a lean and a swing, all on springs. Drums push it, and it comes from far away and leaves through the lens. Nobody sets it down anywhere, so it never jumps. The mixer draws it last. A scene about the logo says where it wants it with `place(signal)` (parts of the free room across and up, and the size), and works with where it is through `bodyAt(p)`, `bodySpot`, `bodyScale()` and `bodyLit`. Logo ink does this. A scene that draws a logo of its own goes in the `marked` list in `src/shader/director.ts`, and the travelling one stays away while it is on.

`src/shader/mark.ts` turns a picture into the distance field. A picture without transparency loses a flat background, or becomes a card. A black logo turns bone white.

**The Director.** Say where a new scene is at its best in `suits` in `src/shader/director.ts`: `drop`, `breakdown` or `steady`. A scene with `byHand: true` is only ever picked by a person. A scene that leaves the screen starts from black when it returns, but `mem` is kept, so it can come back with another look. With `steeps: true` it starts from the picture it takes over from.

**Changes of scene.** `between()` in `src/shader/director.ts` picks a change for each pair, and of those it takes the one nobody has seen for longest. `src/shader/show.ts` draws them:

| Change               | What happens                                                                        |
| -------------------- | ----------------------------------------------------------------------------------- |
| Through              | The camera flies into the round thing of the old picture, and the new one is inside |
| Pour                 | The old picture is liquid and drains into the new one's round thing                 |
| Shatter              | The old picture is a pane of glass: it cracks, pieces fall, the last ones fly past  |
| Mosh                 | Broken video: the new picture moves blocks of the old one, then replaces them       |
| Twin                 | A double: a half from each side, one per track, squeezes the old picture out        |
| Grow                 | The new scene is inside the logo, whose strokes swell                               |
| Wipe                 | The logo flies at the lens with the new picture in it                               |
| Melt, tear, dissolve | It runs down the glass, rips in slabs, or fades in its own trails                   |

Tell the first two where to go with `focus(own)`: x, y and radius of the round thing in your picture, from what `each` returned. A phrase change takes 8 beats, or 16 in a breakdown. A quick fader cut breaks the picture within a beat. Nothing is a hard cut: a drop nobody could see coming breaks the old picture on the hit.

**The mix.** `src/shader/mix.ts` follows every deck, not only the loudest. When a new track is in the room and its drop is up to 16 beats away (32 if the old track is quiet), the Director starts to open the drop's scene inside the current one: a third of the way by the last bar, three quarters by the hit. The hit throws it wide open, and what is left of the old picture flies out over two beats. A drop seen less than six beats ahead gets the beats that are left. If the DJ pulls the fader, loops, jumps, brakes or stops, it closes again and nothing is used up. A loop roll of a beat or less holds it for up to eight beats, and with every fader down the count goes on in the dark. If only the bass is cut, scenes wind up in case it is swapped on the beat, but the last beat hardly sinks. A deck that nobody hears, or that is under a third as loud as the loudest, never changes the picture. Over two other decks with their bass in, nothing opens early, but the drop still lands. Two drops at once, a bass swap, a quick cut and a track that has left each have their own answer. In TypeScript, `each` can read these as `into`, `dueDeck`, `grow`, `moments`, `moment` and `momentDeck`, and the colours as `feed.tints`.

Track colours come from the cover, else the key, else the logo that is worn. A private track's cover is never used. No scene has to use them; the incoming colour also reaches the edges and highlights of every scene by itself.

**Doubles.** When two tracks drop on the same beat, each gets a side of the picture and two colours, and keeps them until one of them has left. Before the hit the halves close in over whatever change is running, however late the second track came up. From the hit on the whole picture is lit in the two colours. The seam between them is the waveform, and the louder bass pushes it across. If both covers have the same colour, one track takes its other colour, its key's or the logo's. In TypeScript: `twin` before the hit, then `pair` (0 to 1) and `lean` (1 is all left), and the colours in `feed.sides`. In GLSL `tint(t)` follows the side by itself.

**Drops.** `src/shader/show.ts` promises every scene the same frame: in the last beat before a drop the picture pulls in and sinks, and the hit throws it out and lights all of it. Both are weaker when `punch` is. It never goes black first, so do not add black of your own. Add your own wind-up and landing on top, timed with `due`.

Design at full intensity. **Limit flashing** works on the finished picture, and a scene never needs to know about it. Never show track titles.

## Test one

Cut the slices once. They stay in `work/`, outside git:

```
cargo build --release -p selecta-engine --example stage-sound
node Scripts/shader-slices.mjs <take folder> drop 35
node Scripts/shader-slices.mjs <take folder> full 1264
node Scripts/shader-slices.mjs <take folder> blend 485
```

Any take with replay data works. A name of your own and a length in seconds cut other moments: `<take folder> my-double 1374 34`. Tracks are looked up in the library next to the takes for waveforms the take did not keep, keys and cover colours. No titles are written.

Then render exact frames with sound:

```
node Scripts/shader-lab.mjs ring-burst                 all three slices, 1080p60
node Scripts/shader-lab.mjs ring-burst drop --limit    with Limit flashing on
node Scripts/shader-lab.mjs ring-burst full --from 4 --seconds 6 --size 1280x720
node Scripts/shader-lab.mjs auto drop --seed 2         the Director; the seed sets its order
node Scripts/shader-lab.mjs ring-burst drop --logo my.png            your own logo
node Scripts/shader-lab.mjs ring-burst drop --logo my.png --wear both  taking turns
node Scripts/shader-lab.mjs auto blend --strip          with the decks, drops and changes drawn on top
node Scripts/shader-lab.mjs --play                     live in your browser
```

Each slice leaves `clip.mp4`, `sheet.png` (24 moments), `motion.png` (16 frames in a row from a kick) and `score.json` in `work/lab/<scene>/<slice>`. Look at both pictures before trusting a number.

The score says how closely brightness and motion follow the kick, drums, bass and highs (1 is perfect), how far brightness jumps on a kick against the clip's average (`pulse`), how a drop compares with the breakdown before it, the most large flashes in any second and the part of the picture that gets more than three, how far the screen jumps at each drop, and GPU time. Kick and snare times come from Selecta's own drum stems, not from the detector the scene uses.

To see how a weak card copes, name one: `SELECTA_LAB_GPU="--use-angle=d3d11 --use-adapter-luid=0,<id>"`. On a processor's own Radeon with two cores, at 1920 × 1080 and with the mixing pass counted, Logo ink takes 14 ms, Undertow 21 (26 lit for a double), Lens 33 and Collapse 44 to 65. A change of scene between Logo ink and Undertow takes 47 as Pour and 89 as Shatter. The app then draws them with fewer pixels. What a card can afford is decided once for each change. A card that already struggles never draws two scenes at once: in a wind-up it keeps the old scene, and then the last picture of the old one melts off the new one. If a change turns out too much halfway, the old scene stands still from there and the new one carries on. Read textures with `textureLod(..., 0.)`: with `texture` inside a branch the same card needed over 100 ms for the mixing pass alone.

If the graphics card is full, the lab falls back to another GPU or a slow software one and says so. `score.json` names the one it used.

## How it hears

The app sends sound to the Stage page about 30 times a second: a row of eight band levels for every 10.7 ms, a 64-band spectrum of the last 43 ms, and 21 ms of waveform. This is separate from the audio thread, which only copies samples it already had. A hit reaches the scene about 50 ms after it sounds.

`src/shader/signals.ts` finds hits with a small set of weights fitted to drum stems by `Scripts/shader-onsets.py`. Between 150 and 190 BPM the deck's beat grid helps tell a snare from a kick. While the headphone analyser is open the page gets no sound rows and works from the waveform instead.
