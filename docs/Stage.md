# Stage

Selecta can draw your decks as one video frame for a VRChat world's video player. OBS loads the frame as a **Browser Source** and streams it; the world shows the stream on its screens.

Testing builds only for now (feature flag `stage`).

## Start it

1. Open **File → Settings → OBS & visuals**. Under **Stage page for OBS**, press **Start stage**.
2. Choose **ESRR** or **Orbit**, set title visibility, then press **Copy stage address**. Paste a fresh address into OBS after changing these options. Existing sources keep their previous settings.
3. In OBS add a **Browser** source. Paste the address into **URL**, tick **Custom frame rate** and set **FPS** 30. Leave **Shutdown source when not visible** off. Set **Width** and **Height** to the layout's size: 1280 × 720 for `simple`, 1920 × 1080 for `orbit`.
4. For Orbit, turn on **ADVANCED UV** on the world's Googie board (upper deck). Without it the world expects a plain 16:9 picture, so use `simple`.

The page only reads. It cannot change anything in Selecta, and only programs on this computer can open it. Start the stage again after restarting Selecta; until then the page shows **STAGE STANDBY** and reconnects by itself.

## Layouts

Layouts are JSON files in the `Stage` folder of your profile. Selecta writes `simple.json` (any world, plain 16:9) and `orbit.json` the first time the stage starts and never overwrites them. Add your own as `<name>.json` with a name of lowercase letters, digits and dashes, then use `?layout=<name>`.

```json
{ "name": "simple", "size": [1280, 720], "background": "#05080c",
  "deck_colors": ["#39dce2", "#ff9853", "#bd9aff", "#61e3a2"],
  "zones": [
    { "id": "a", "rect": [0, 0, 640, 300], "content": "deck", "deck": "loudest" },
    { "id": "wave", "rect": [0, 300, 1280, 240], "content": "waveform", "deck": "loudest", "beats": 16 }
  ] }
```

`size` sets the frame (default `[1280, 720]`); the page draws at exactly that size. `orbit.json` is Orbit's packed layout at 1920 × 1080 (`orbit-advanced-1080-v3`): four pillar TVs with beat-driven contours, the DJ front screen (picture turned 90° clockwise into its tile), the laptop view, the four CDJ screens (decks 1–4 from the DJ's left), the ring strip split across `ring-a` and `ring-b`, and the reserved DMX strip kept black. Gutters between tiles stay black.

Each zone:

| Key | Meaning |
| --- | --- |
| `id` | Unique name, letters, digits, `-` and `_`. |
| `rect` | `[x, y, width, height]` in frame pixels from the top left, before rotation. |
| `uv` | Instead of `rect`: `[u0, v0, u1, v1]` as Unity UVs (origin bottom left). |
| `rotate` | Degrees about the zone's centre. At 90 or 270 the content is drawn at height × width, so a `waveform` with `rotate: 270` scrolls downward. |
| `flip` | `"h"`, `"v"` or `"hv"`, for surfaces whose UVs are mirrored. |
| `inset` | Dark gutter inside the zone in pixels (default 6). |
| `content` | `deck`, `waveform`, `ring`, `clip`, `text`, `image`, `blank`. `show`, `spectrum`, `wash` and `mirror` draw music-driven graphics. `video` is reserved. |
| `deck` | `1`–`16`, `"loudest"` or `"loudest2"` (ranked by post-fader level, with a margin so zones do not flicker). A deck number beyond the decks in use draws a dim card. |
| `beats` | Waveform length in beats (`waveform` default 16, the strip in `deck` default 8). |
| `scroll` | `waveform` only: `"left"` (default) or `"down"` (upright zone, music moving downward). |
| `part`, `parts` | `ring` only: the zones of one logical strip, numbered from 0, left to right (default `parts` 2). Each zone shows its piece; the pieces join into one band. Until the audio-driven wash arrives the strip shows the loudest deck's colour flowing one stripe per beat. |
| `titles` | `deck` only: `"audible"` (default; a title appears once that deck has been heard, so a cued track is not spoiled), `"always"` or `"never"`. Private tracks always show **ID**. |
| `text` | `text` only: up to 80 characters. |
| `src` | `image`: a `.png`, `.jpg` or `.webp` file in the `Stage` folder. `clip`: a video file in `Stage/media`. |
| `color` | `blank` only: fill colour, default black. |

A mistake in a layout (bad JSON, a zone outside the frame, a repeated id) is shown on the page in words instead of a blank frame.

## Orbit laptop

The default shows generated DJ and VJ views side by side. You can choose either alone. For the real app, choose **Selecta window via OBS** and paste the updated address. Put a **Window Capture** restricted to Selecta below Stage. Fit the capture into a 512 × 300 box at x 0, y 780. Leave the rest of the background black. Check a local recording after minimizing or reopening Selecta. Any dialog in the captured window could appear on screen.

The ESRR and Orbit choices use built-in layouts, leaving profile edits untouched. A URL with `?layout=orbit` continues to use the profile file. Set `titles=off` to hide automatic titles on that source. This affects the picture only. It cannot redact text in a window capture or clip.

## Clips

A `clip` zone loops a video from `Stage/media`, muted (the stream's audio is the DJ mix), cropped to fill the zone. Orbit's optional loop expects `laptop.webm`; until the file is there it shows "put laptop.webm in Stage/media". Selecta does not supply clips.

Use WebM (VP9). H.264 in OBS's browser source has not been checked. To convert a clip and drop its sound:

```
ffmpeg -i gameplay.mp4 -an -c:v libvpx-vp9 -b:v 2M -vf scale=1024:-2 laptop.webm
```

## Calibrating a world

Add `?test=1` (for example `...?layout=orbit&test=1`). Every zone is drawn as a coloured box with its id, rotation, flip and size, a yellow block in its top-left corner and an arrow pointing to its top. In the world, adjust the layout until every label reads upright and the yellow block sits top left on its surface.

`?demo=1` draws four made-up decks without Selecta, in any browser, to try layouts.

## What a deck zone shows

On a small zone (under 150 px high or 240 px wide, such as Orbit's 212 × 116 CDJ screens): the deck colour, a big BPM, a PLAY / CUE / STOP block and a thick progress bar. On larger zones: a deck-colour band, a jog ring whose white segment turns at 33⅓ rpm with the track (cover art in the centre, a halo while playing), the BPM large with the key beside it, one title line, a PLAY / CUE / STOP pill, a progress bar and a short scrolling waveform with a white playhead.
