# Stage

Selecta can draw your decks as one video frame for a VRChat world's video player. OBS loads the frame as a **Browser Source** and streams it; the world shows the stream on its screens.

Open **Visuals** to set up the feed.

## Run the switcher

Open **Visuals** beside the display presets. [Run visuals during a set](manual.md#run-visuals-during-a-set) covers Preview, Take, Auto and OBS setup. Choose **Load layout** to recall a venue file, including your own Eclipse edits. **Save draft** stores both venues privately. Only **Take** or an enabled Auto cue updates the managed OBS picture.

The OBS panel lets you connect on this computer, add or repair the selected venue scene, or set up audio alone. Verify the source preview and audio meters before switching OBS scenes. The Program monitor shows Selecta's output and does not include OBS overlays or confirm transmission.

## Are they on screen?

The **Visuals** button in the title bar says so:

| Word | Meaning |
| --- | --- |
| none | Visuals are off. |
| **Ready** | On, but not in OBS's live picture. Point at the button to see why. |
| **In OBS** | In OBS's live picture and drawing. OBS is not streaming, or Selecta can't tell. |
| **On air** | The same, and OBS says it is streaming. |
| **Not showing** | OBS should be showing them, but something is wrong. Amber, or red while OBS streams or records. |

Press the button on **Not showing** to see what is wrong and what to do. A problem shows after about five seconds, so changing scenes does not set it off. **Hidden in OBS** may be on purpose: press **Dismiss**. Connect OBS to get the full answer. Without that, Selecta only knows what the page in OBS can tell. Selecta can't see if something covers the visuals in OBS, or what viewers get. While OBS loads five or more large clips at once, a frozen page can take longer to show.

## Live shaders

Live shaders are pictures the graphics card draws from the music as it plays. Kicks, snares, bass and hats each move something different, and a breakdown looks nothing like a drop.

In **Visuals**, open the clip bank menu and choose **Live shaders**. Every tile is a live preview. Click one to put it in **Preview** on the selected surfaces, then press **Take**.

| Tile              | What it is                                                                                |
| ----------------- | ----------------------------------------------------------------------------------------- |
| **Director**      | Picks the scenes itself. Start here.                                                      |
| **Broken signal** | The logo on a station that snares smash and kicks repair.                                 |
| **Logo ink**      | The logo is the ink. Each downbeat lays it down, and the music carries it off.            |
| **Lens**          | A black hole. It bends the light of whatever passes behind it.                            |
| **Liquid**        | Molten metal, folded and torn, with the logo pressed up from below.                       |
| **Broken mirror** | The logo in glass, steel and black stone. A snare shatters it, the next one puts it back. |
| **Orrery**        | Four small worlds that keep time by beats, drawn in thin lines.                           |
| **Collapse**      | A star's life: it is crushed before the drop, bursts on it and leaves a pulsar.           |
| **Edge of now**   | An eclipse that is a record, over a black sea and burning mountains.                      |
| **Breakneck**     | A road between the logo's bars, as tall as buildings.                                     |
| **Undertow**      | The picture pours into itself: ridges and worms that the drums rake, punch and turn over. |
| **The Swallow**   | Creatures that sing the track and eat each other. The Director never picks it.            |

**The Director** follows the mix. It changes on eight- and sixteen-bar lines, picks a different scene each time and keeps its biggest scenes for drops. One scene turns into the next: the camera flies into the end of the tunnel or the black hole and comes out in the new picture, the old one drains away like liquid, breaks like glass, falls apart like broken video, melts or tears. When you blend in a new track, its colours seep into the picture, and in its build-up the next scene starts to open inside the current one. The drop throws it wide open. Two tracks that drop together close in from both sides, each in its own colours, and slam shut on the drop. From there each track keeps its own half of the picture until one of them has left, and the louder bass pushes the line between them. Swap the bass on the drop, roll into it or pull every fader out before it, and it still lands. Pull the fader back, loop or jump away, and it closes again. A deck that only you hear changes nothing. A hard cut to another deck breaks the picture within a beat, and a bass swap tears it. It works while **Visuals** is closed. The Program monitor and OBS each run their own Director, so they can differ for a while if one was opened later.

**The logo.** Scenes that show a logo use Selecta’s bars. To put your own logo on the stage, add a **Logo** layer in the visual layout editor.

**Next** and **Auto** also work with **Live shaders** open. Auto then takes a new scene every sixteen bars, chosen by what the music is doing.

**Intensity** sets how hard a shader hits. 100% is everything it has. Lower is calmer, with softer hits and slower changes. Each surface remembers its own setting. Screens that show the same shader at the same size and intensity share one picture; at different intensities each costs its own.

In Orbit the four pillars share one wide picture, the front screen gets its own, and the ring wears a band from the pillars. To use a scene on one screen, select that screen first.

The first time a scene appears, the graphics card may need several seconds to prepare it. The standard show fills in until then. It also fills in on a computer without WebGL 2 or a working graphics card. If the card was only busy, the page tries again by itself, and **Visuals** says when its own preview has no card. When the card cannot keep up, the picture gets softer instead of slower. [Shader scenes](Shaders.md) explains how to write one.

## Limit flashing

**Limit flashing** in **Visuals** starts on. It allows at most three large flashes a second in the finished picture, in brightness and in red, and softens saturated red. The picture stays sharp: where it would flash more often, that part of it stays darker until the next flash is due. Blackouts pass, and one flash is kept for a drop, so it still lights the screen after a busy wind-up. Busy scenes look clearly calmer and darker with it on. It covers every scene and clip. Leave it on for streams and mixed crowds. Turn it off when the room expects strobes: the picture then goes out untouched. Selecta remembers your choice.

## Reveal a clip on the beat

In **Layout**, put a second clip above the base footage. Select it and set **Mask** to a high-contrast WebM loop. Bright shapes reveal the upper clip. **Invert mask** swaps the visible and hidden areas.

Set **Opacity follows** to **Bass** and **Depth** to 75%. With opacity at 80%, the layer fades between 20% in silence and 80% at full bass. At 100% depth it disappears in silence. Try **Mids** for vocals or **Highs** for hats. Stage uses the smoothed master spectrum when available.

Under **Add effect**, choose **spiral** and then **bloom**. The bass widens the zoom, and the rotation swings over 16 beats. Both effects stay inside the mask. Check the packed frame before pressing **Take**.

## Manual source setup

1. Open **File → Settings → OBS & visuals → Advanced**. Under **Stage page for OBS**, press **Start stage**.
2. Choose **ESRR** or **Orbit**, set title visibility, then press **Copy stage address**. Paste a fresh address into OBS after changing these options. Existing sources keep their previous settings.
3. In OBS add a **Browser** source. Paste the address into **URL**, tick **Custom frame rate** and set **FPS** 30. Leave **Shutdown source when not visible** off. Set **Width** and **Height** to the layout's size: 1280 × 720 for `simple`, 1920 × 1080 for `orbit`.
4. For Orbit, turn on **ADVANCED UV** on the world's Googie board (upper deck). Without it the world expects a plain 16:9 picture, so use `simple`.

The page only reads. It cannot change anything in Selecta, and only programs on this computer can open it. Start the stage again after restarting Selecta; the page reconnects by itself. Venue presets go black when disconnected. Custom layouts show **STAGE STANDBY**.

## Layouts

Layouts are JSON files in the `Stage` folder of your profile. Selecta writes `simple.json` (any world, plain 16:9) and `orbit.json` the first time the stage starts and never overwrites them. Add your own as `<name>.json` with a name of lowercase letters, digits and dashes, then use `?layout=<name>`.

```json
{
  "name": "simple",
  "size": [1280, 720],
  "background": "#05080c",
  "deck_colors": ["#39dce2", "#ff9853", "#bd9aff", "#61e3a2"],
  "zones": [
    {
      "id": "a",
      "rect": [0, 0, 640, 300],
      "content": "deck",
      "deck": "loudest"
    },
    {
      "id": "wave",
      "rect": [0, 300, 1280, 240],
      "content": "waveform",
      "deck": "loudest",
      "beats": 16
    }
  ]
}
```

`size` sets the frame (default `[1280, 720]`); the page draws at exactly that size. `orbit.json` is Orbit's packed layout at 1920 × 1080 (`orbit-advanced-1080-v3`): four pillar TVs with mirrored folds, the DJ front screen (picture turned 90° clockwise into its tile), the laptop view, the four CDJ screens (decks 3, 1, 2, 4 from the DJ's left), the ring strip split across `ring-a` and `ring-b`, and the reserved DMX strip kept black. Gutters between tiles stay black.

Each zone:

| Key                                      | Meaning                                                                                                                                                                                                              |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`                                     | Unique name, letters, digits, `-` and `_`.                                                                                                                                                                           |
| `rect`                                   | `[x, y, width, height]` in frame pixels from the top left, before rotation.                                                                                                                                          |
| `uv`                                     | Instead of `rect`: `[u0, v0, u1, v1]` as Unity UVs (origin bottom left).                                                                                                                                             |
| `rotate`                                 | Degrees about the zone's centre. At 90 or 270 the content is drawn at height × width, so a `waveform` with `rotate: 270` scrolls downward.                                                                           |
| `flip`                                   | `"h"`, `"v"` or `"hv"`, for surfaces whose UVs are mirrored.                                                                                                                                                         |
| `inset`                                  | Dark gutter inside the zone in pixels (default 6).                                                                                                                                                                   |
| `content`                                | `deck`, `waveform`, `ring`, `clip`, `text`, `image`, `blank`. `shader` draws a live shader. `show`, `spectrum`, `wash` and `mirror` draw music-driven graphics. `video` is reserved.                                 |
| `deck`                                   | `1`–`16`, `"loudest"` or `"loudest2"` (ranked by post-fader level, with a margin so zones do not flicker). A deck number beyond the decks in use draws a dim card.                                                   |
| `beats`                                  | Waveform length in beats (`waveform` default 16, the strip in `deck` default 8).                                                                                                                                     |
| `scroll`                                 | `waveform` only: `"left"` (default) or `"down"` (upright zone, music moving downward).                                                                                                                               |
| `part`, `parts`                          | `ring` only: the zones of one logical strip, numbered from 0, left to right (default `parts` 2). Each zone shows its piece; the pieces join into one band. A continuous crest travels around the room over 32 beats. |
| `titles`                                 | `deck` only: `"audible"` (default; a title appears once that deck has been heard, so a cued track is not spoiled), `"always"` or `"never"`. Private tracks always show **ID**.                                       |
| `text`                                   | `text` only: up to 80 characters.                                                                                                                                                                                    |
| `src`                                    | `image`: a `.png`, `.jpg` or `.webp` file in the `Stage` folder. `clip`: a video file in `Stage/media`.                                                                                                              |
| `scene`                                  | `shader` only: `auto` (default, the Director) or a scene in `src/shader/scenes`. A name Selecta does not know also gives you the Director. `part` and `parts` cut one picture across screens.                        |
| `effects`                                | For clips and images, choose `off` (default), `pulse`, `prism` or `impact`.                                                                                                                                          |
| `stack`                                  | Up to six passes in order, chosen from `bloom`, `zoom`, `spiral`, `radial`, `mirror` and `mono`.                                                                                                                     |
| `mask`                                   | A PNG or WebP alpha mask, or a WebM brightness mask. Set `invertMask` to reverse a video mask.                                                                                                                       |
| `opacity`, `opacityBand`, `opacityDepth` | Maximum opacity from 0 to 1, the band (`off`, `bass`, `mid`, `high`, `energy`) and the fraction that fades in silence. Defaults are 1, `off` and 0.75.                                                               |
| `intensity`                              | Effect strength from 0 to 1. The default is 0.65 for footage and 1 for `shader`.                                                                                                                                     |
| `flashes`                                | Set to `true` to add brief highlights. Defaults to `false`.                                                                                                                                                          |
| `color`                                  | `blank` only: fill colour, default black.                                                                                                                                                                            |

A mistake in a layout (bad JSON, a zone outside the frame, a repeated id) is shown on the page in words instead of a blank frame.

## Rehearsal

Add `&demo=1` to a preset address for a silent 64-beat loop. The fabric narrows during the build and opens into an iris at the drop. Add `&beat=28` to hold the build or `&beat=32.5` to inspect the drop. Remove both parameters before the set.

## Orbit laptop

In **Visuals → Orbit**, choose **Selecta window** in the laptop menu, then **Take & share window**. On Windows the live Orbit source fits the main Selecta view into the laptop, including your library, private titles and settings. Other apps stay out. The in-app monitors show a placeholder to avoid a repeating picture. Press **Stop sharing window** to switch the laptop back to DJ view. Restarting Selecta also stops sharing.

**Track cards** puts the cover, title, artist and a three-band waveform on the laptop and each deck. The loading DJ appears in B2B when known. The cards reveal details once the track is heard and hide private tracks. Press **Take** to send them live. **Track list** changes only the laptop and keeps its title policy.

The static source defaults to DJ and VJ views side by side. For manual OBS compositing, choose **Selecta window via OBS** and paste the updated address. Put a **Window Capture** restricted to Selecta below Stage. Fit the capture into a 512 × 300 box at x 0, y 780. Leave the rest of the background black. Check a local recording after minimizing or reopening Selecta. Any dialog in the captured window could appear on screen.

The ESRR and Orbit choices use built-in layouts, leaving profile edits untouched. A URL with `?layout=orbit` continues to use the profile file. Set `titles=off` to hide automatic titles on that source. This affects the picture only. It cannot redact text in a window capture or clip.

## Clips

A `clip` zone loops a video from `Stage/media`, muted (the stream's audio is the DJ mix), cropped to fill the zone. Orbit's optional loop expects `laptop.webm`; until the file is there it shows "put laptop.webm in Stage/media". Selecta does not supply clips.

In **Visuals**, select a screen or group such as **Pillars**, then choose a clip or image. **Effects** shows how many selected screens contain footage. You can also select individual screens in **Layout**.

**Pulse** pushes in with the kick and drifts with the mids. **Prism** separates colors on bright hits. **Impact** pulls in during a build and sends a zoom echo out on the drop. Adjust **Intensity** in Preview, then press **Take** to update Program. Changing an effect stops Auto. Switching clips keeps the effect on that screen.

**Beat highlights** starts off. Enabling it adds brief highlights on strong downbeats or drops, which can affect photosensitive viewers. Choose **Off** to clear the effect and the highlights, then **Take** to send the clean picture live.

Use WebM (VP9). H.264 in OBS's browser source has not been checked. To convert a clip and drop its sound:

```
ffmpeg -i gameplay.mp4 -an -c:v libvpx-vp9 -b:v 2M -vf scale=1024:-2 laptop.webm
```

## Calibrating a world

Add `?test=1` (for example `...?layout=orbit&test=1`). Every zone is drawn as a coloured box with its id, rotation, flip and size, a yellow block in its top-left corner and an arrow pointing to its top. In the world, adjust the layout until every label reads upright and the yellow block sits top left on its surface.

`?demo=1` draws four made-up decks without Selecta, in any browser, to try layouts.

## What a deck zone shows

On a small zone (under 150 px high or 240 px wide, such as Orbit's 212 × 116 CDJ screens): the deck colour, a big BPM, an AIR / PLAY / CUE / STOP block and a thick progress bar. On larger zones: a deck-colour band, a jog ring whose white segment turns at 33⅓ rpm with the track (cover art in the centre, a halo while playing), the BPM large with the key beside it, one title line, a PLAY / CUE / STOP pill, a progress bar and a short scrolling waveform with a white playhead.
