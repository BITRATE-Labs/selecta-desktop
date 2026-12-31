# Stage

Open **Visuals** to choose what the audience sees. You can stream the picture and master mix straight to VRCDN, Twitch, YouTube, Kick or your own server, send the picture to OBS, or do both.

## Go live

1. Open **Visuals → Stream**. Once you have a profile, the button carries the name of its service. Give the profile a name, choose the **Service** and paste your stream key. **Add service** sends the same show to another one at the same time. Choose **Full frame** or **Orbit** under **Picture**, then **Save profile**. Choose **New** for another profile.
2. Check the live picture, including any webcam or window capture. Check the master mix. The stream includes master effects. Speaker volume, headphone cue and local EQ stay on your computer.
3. Pick the profile, choose **Go live…** and check the name before you confirm **Go live**. The panel shows the audio rate, time live and total send rate. Open **Stream health** to check for missing audio, dropped frames or reconnects.
4. Choose **Stop** to end the stream on every service in the profile. Stop before switching profiles or closing Selecta. The app never starts a stream just because you opened it.

| Service           | Where the key is                                                                                                        | Connection                                                                                                    |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| **VRCDN**         | Your VRCDN account                                                                                                      | RTMP, unencrypted                                                                                             |
| **Twitch**        | [Creator Dashboard → Settings → Stream](https://dashboard.twitch.tv/settings/stream)                                    | RTMPS to the nearest ingest                                                                                   |
| **YouTube**       | [Live Control Room → Stream](https://www.youtube.com/live_dashboard)                                                    | RTMPS                                                                                                         |
| **Kick**          | [Creator Dashboard → Channel → Stream URL and Key](https://help.kick.com/en/articles/7066931-how-to-stream-on-kick-com) | RTMPS. Compare the **Address** with the URL shown there                                                       |
| **Custom server** | Whoever runs it                                                                                                         | `rtmp://` or `rtmps://`, with the application, such as `rtmps://server/live`. Keep the key out of the address |

Windows protects saved profiles for your sign-in. A saved key belongs to its service and address. Change either and Selecta asks for the key again. Over unencrypted RTMP, the key, picture and audio travel in the open. Use a network you trust. RTMPS checks the server's certificate before it sends the key.

Selecta encodes once, however many services a profile has. Your upload carries a full stream for each: two services at 3,500 kbps need about 7,700 kbps. Each has its own connection. If one drops, Selecta keeps trying it while the others play on, and the title bar names it. A refused key stops only that service. To use a corrected key, stop the stream and edit the profile.

If the picture stops, the sound goes on and your viewers see the last picture until Selecta has a new one. A notice below the title bar shows a stream that reconnects, stops or has no new picture. After a stop, **Go live** in it starts the same profile again.

**Links for VRChat.** On a PC use VRCDN's RTSPT link, `rtspt://stream.vrcdn.live/live/<name>`. Quest needs the MPEG-TS link, `https://stream.vrcdn.live/live/<name>.live.ts`. `<name>` is your stream's name at VRCDN, never the stream key. Keep the stream at 30 fps, also from OBS. [VRCDN recommends it](https://wiki.vrcdn.live/en/Known-Issues) because players drift when the stream runs far faster than the game.

**Try Twitch without going live.** Add `?bandwidthtest=true` to the end of the key and go live. Your channel stays offline, and [Twitch Inspector](https://inspector.twitch.tv) shows [what arrives](https://dev.twitch.tv/docs/video-broadcast/). Paste the plain key before the show.

New profiles use 720p at 30 fps. H.264 video targets 3,500 kbps, [as VRCDN recommends](https://wiki.vrcdn.live/en/stream/Getting-Started). **Quality** also offers 2,500 or 3,000 kbps at 720p. Orbit adds 1080p at 5,000 kbps. Selecta requests a keyframe every second with VRCDN, which requires it, and every two seconds otherwise. These values are in [stream-services.json](../src/stream-services.json). The master uses 48 kHz stereo AAC at 320 kbps. If the Windows encoder declines that rate, Selecta tries 256 and then 192 kbps. The live panel shows the rate it accepted.

[VRCDN counts audio and video together](https://wiki.vrcdn.live/en/stream/troubleshooting). The defaults add up to 3,820 kbps before network overhead. The actual rate varies with the picture. If the connection struggles, lower the video rate before the next set.

## Send the same show to OBS

In **Visuals → Stream**, turn on **Also send via Spout** for the selected layout. It also works with the stream off. Spout sends the picture only. Use **Selecta Sound** for the master in OBS and check that desktop audio does not duplicate it.

Stopping the stream leaves Spout running. An OBS scene using the Spout source can keep it active even when **Also send via Spout** is off. Changing the Spout frame rate leaves the direct stream at 30 fps. To stream only through OBS, leave this one off and start the stream in OBS.

## Spout or web page

**Visuals → OBS → Output** says who draws the picture:

| Output       | What happens                                                                                                                                                                                 |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Spout**    | Selecta draws the picture once and hands it to OBS, Resolume and others on this computer. OBS needs the [Spout plugin](https://github.com/Off-World-Live/obs-spout2-plugin/releases/latest). |
| **Web page** | OBS draws the picture itself in a **Browser Source**. Nothing to install. The **Live** picture in Visuals is then a second drawing.                                                          |

Selecta starts with Spout when OBS has the plugin. If OBS already has your web page, it stays until you press **Spout**.

**Add to OBS** adds the source for the chosen output. Changing **Output** later puts the new source in every place where the old one is on, at the same size and in the same order, with a copy of its filters. The old one stays in the scene, off and unloaded, so you can go back. Selecta doesn't do this while OBS is live. Take the source out of an OBS group first.

With Spout:

- **Sender** is the name other programs see: `Selecta` for **Full frame** at 1280 × 720, `Selecta Orbit` for **Orbit** at 1920 × 1080. In Resolume, pick it under **Sources**.
- **Frame rate** is 30 or 60. 60 needs more of the graphics card.
- Selecta sends once it is connected to OBS and OBS has the source. For Resolume, others and an OBS it is not connected to, turn on **Always send**. It is set for **Full frame** and **Orbit** separately, stays on after a restart, and **Web page** turns it off. Pressing **Spout** turns it on if OBS has no source to change.
- The **Live** picture in Visuals is the very picture that goes out.
- OBS, Resolume and Selecta must use the same graphics card. If OBS uses another, Selecta goes back to the web page and says so. It can't tell behind a filter in OBS that hides the whole picture.
- If the picture stops, OBS keeps the last one while Selecta restarts it, mostly within a second. After 15 seconds the web page takes over in OBS, also while you stream. It stays until you choose **Spout** again. This also replaces a Spout source you named yourself.
- If the graphics card has no memory for both pictures, the one on program in OBS is sent.
- Only one Selecta can send at a time. A second one says **Another Selecta is sending**.
- The computer's screen stays on while Selecta sends.

**Clear background** leaves out the layout's background colour, so OBS shows what is under the source, such as a camera. Areas that a layer fills stay as they are. In a Spout source you made or renamed, set the composite mode to premultiplied alpha yourself.

## Run the switcher

Open **Visuals** beside the display presets. [Run visuals during a set](manual.md#run-visuals-during-a-set) covers the tiles, Take, Auto and OBS setup. A tile goes live at once: a visual, a clip, or a file under **Layouts**, your own included. What you edit in **Layout** stays private: **Preview** shows it beside the tiles until you press **Take**. **Save draft** stores both venues privately.

The OBS panel adds the chosen picture with the sound, or the sound alone, and sets them right again. Verify the source preview and audio meters before switching OBS scenes. The **Live** picture shows Selecta's output and does not include OBS overlays or confirm transmission.

## Scenes

**Scenes** in **Visuals** and **Layout** is your own list for each destination. A new profile starts with **Main** and **Starting soon**. Rename or delete them like any other.

A click loads a scene into **Preview**, and **Take** puts it on air. **Live** marks the scene that is on air exactly as you saved it.

| To                    | Do this                                                                                        |
| --------------------- | ---------------------------------------------------------------------------------------------- |
| Add                   | **+** keeps Preview as a new scene. Type its name.                                             |
| Rename                | Right-click and choose **Rename**, or press F2.                                                |
| Duplicate             | Right-click and choose **Duplicate**. The copy stands next to it.                              |
| Reorder               | Drag it, or right-click and choose **Move left** or **Move right**.                            |
| Delete                | Right-click and choose **Delete**, or press Delete. **Undo** brings it back to the same place. |
| Keep what you changed | **Update** and the scene's name, shown once Preview differs. **Undo** brings the old one back. |
| Change the message    | In **Layout**, select the **Starting soon** layer and type in **Text**.                        |

Changing the list never changes what is on air.

## Are they on screen?

The **Visuals** button in the title bar says so:

| Word            | Meaning                                                                                         |
| --------------- | ----------------------------------------------------------------------------------------------- |
| none            | Off                                                                                             |
| **Ready**       | On, but not in OBS's live picture. Point at the button to see why.                              |
| **In OBS**      | In OBS's live picture and drawing. OBS is not streaming, or Selecta can't tell.                 |
| **On air**      | The same, and OBS says it is streaming.                                                         |
| **Not showing** | OBS should be showing them, but something is wrong. Amber, or red while OBS streams or records. |

Press the button on **Not showing** to see what is wrong and what to do. A problem shows after about five seconds, so changing scenes does not set it off. **Hidden in OBS** may be on purpose: press **Dismiss**. Connect OBS to get the full answer. Without that, Selecta only knows what the page in OBS can tell, or that it sends the picture through Spout. It can't see whether Resolume or another program shows it. Selecta can't see if something covers the visuals in OBS, or what viewers get. While OBS loads five or more large clips at once, a frozen page can take longer to show.

## Live shaders

Live shaders are pictures the graphics card draws from the music as it plays. Kicks, snares, bass and hats each move something different, and a breakdown looks nothing like a drop.

In **Visuals**, every visual is a tile with its picture. Click one and it is on screen now, with a real transition. The tile of the one that is on says **On screen**, and **Next** is the one the Director would take next. The switch on a tile says whether the Director may choose it. At least one stays on.

| Tile              | What it is                                                                                |
| ----------------- | ----------------------------------------------------------------------------------------- |
| **Broken signal** | A station of slanted bars that snares smash and kicks repair.                             |
| **Ink**           | A wheel of bars is the ink. Each downbeat lays it down, and the music carries it off.     |
| **Lens**          | A black hole. It bends the light of whatever passes behind it.                            |
| **Liquid**        | Molten metal, folded and torn, with a wheel of bars pressed up from below.                |
| **Broken mirror** | A slab of glass, steel or black stone. A snare shatters it, the next one puts it back.    |
| **Orrery**        | Four small worlds that keep time by beats, drawn in thin lines.                           |
| **Collapse**      | A star's life: it is crushed before the drop, bursts on it and leaves a pulsar.           |
| **Edge of now**   | An eclipse that is a record, over a black sea and burning mountains.                      |
| **Breakneck**     | A road between bars as tall as buildings.                                                 |
| **Undertow**      | The picture pours into itself: ridges and worms that the drums rake, punch and turn over. |

**The Director** changes the visual by itself: every **8**, **16**, **32** or **64** bars, or never with **Off**. It starts at 8. A change waits for the phrase line, so it can come a little later. A drop, a hard cut or a track on its way in can bring it forward, to half of the bars at the earliest. With 8, a drop keeps its visual for sixteen bars. With **Off** the visual on screen stays, also through drops: they still set off its own drop, and nothing else. If the next one was already opening, it closes again. A tile you click stays until the next change is due.

It follows the mix, picks a different scene each time and keeps its biggest scenes for drops. One scene turns into the next: the camera flies into the end of the tunnel or the black hole and comes out in the new picture, the old one drains away like liquid, breaks like glass, falls apart like broken video, melts or tears. When you blend in a new track, it cracks open its own cell of the picture, lit in its colours, and in its build-up the next scene starts to open inside the current one. The drop throws it wide open. Two, three or four tracks have a cell each until they leave. A cell is as large as its track is loud, so your faders and the bass knob move the borders, and the borders are the live waveform. Tracks that drop together close in from the outside of every cell and slam shut on the drop. A drop with three or four tracks breaks the cells into small shards, which settle back. Swap the bass on the drop, roll into it or pull every fader out before it, and it still lands. Pull the fader back, loop or jump away, and it closes again. A deck that only you hear changes nothing. A hard cut to another deck breaks the picture within a beat, and a bass swap tears it. It works while **Visuals** is closed. The pictures in Selecta show the visual that OBS shows. A page you open in a browser runs its own Director.

**Your logo.** Beside **Logo**, press **Choose your logo** once and pick a PNG, WebP or SVG. It becomes one solid piece of metal in the middle of the picture that turns slowly, faster when the music is louder, and reflects the scene behind it. **On** means it is there all the time, in one place, through every change of scene. **Off** leaves the middle free, and so does having no logo. **Size** sets how large it is. The scenes take their light from the colours of your logo. Dark letters on it stay dark and readable. A transparent background works best. Without one, a flat background colour is removed, and any other picture is shown as a card. The largest file is 16 MB, or 2 MB for an SVG. Changes reach OBS at once, without a Take.

**Selecta's mark.** Four small bars stand in the bottom right corner of the picture, on Orbit of the front screen. **Selecta mark**, beside your logo, takes them away and brings them back. They never come or go by themselves. With loud music they melt and ripple a little and catch the light, and they always settle again.

**Next** shows the next visual now, or the next clip while a clip is on.

**Intensity** sets how hard a shader hits. 100% is everything it has. Lower is calmer, with softer hits and slower changes. Each surface remembers its own setting. Screens that show the same shader at the same size and intensity share one picture; at different intensities each costs its own.

The Orbit switcher recognizes older clip layouts that alternated quarter turns across all four pillars. Loading a saved shader or cueing one on those screens restores the upright view. The original clip layout keeps its turns. The front screen still turns clockwise in the packed video so it reads upright in the venue.

In Orbit the four pillars share one wide picture, the front screen gets its own, and the ring wears a band from the pillars. To keep a scene on one screen, select that screen first and click a tile. **Director** under the picture hands the screen back. The bars beside **Director** count for all screens it has. While a clip or a picture without a visual is on, they say **Off**, and a number starts the Director.

The first time a scene appears, the graphics card may need several seconds to prepare it. The standard show fills in until then. It also fills in on a computer without WebGL 2 or a working graphics card. If the card was only busy, the page tries again by itself, and **Visuals** says when its own preview has no card. When the card cannot keep up, the picture gets softer instead of slower. [Shader scenes](Shaders.md) explains how to write one.

### Deck colors and motion

In the switcher, **Deck colors** controls how audible decks share a live shader scene. **Off** keeps one picture. **Fixed** holds the division in place. **Rotate** turns it through the frame and **Drift** moves it back and forth. Choose 8, 16, 32 or 64 bars for the motion. **Tint** controls how strongly each deck colors the picture, and **Edge** chooses no line, a soft line or a bright line. These choices apply across shader screens and are independent of when the Director switches scenes.

To watch the output as you mix, choose **Visuals** beside **Mark mix** in Stacked view. The monitor shows the live program before OBS overlays. Choose **Bars** instead for a master spectrum without opening a video output.

## Limit flashing

**Limit flashing** is off until you turn it on under **File → Settings → General → Accessibility**. It allows at most three large flashes a second in the finished picture, in brightness and in red, and softens saturated red. The picture stays sharp: where it would flash more often, that part of it stays darker until the next flash is due. Blackouts pass, and one flash is kept for a drop, so it still lights the screen after a busy wind-up. Busy scenes look clearly calmer and darker with it on. It covers every scene and clip. Turn it on for streams and mixed crowds. While it is off, the picture goes out untouched, strobes included. Selecta remembers your choice.

## Reveal a clip on the beat

In **Layout**, put a second clip above the base footage. Select it and set **Mask** to a high-contrast WebM loop. Bright shapes reveal the upper clip. **Invert mask** swaps the visible and hidden areas.

Set **Opacity follows** to **Bass** and **Depth** to 75%. With opacity at 80%, the layer fades between 20% in silence and 80% at full bass. At 100% depth it disappears in silence. Try **Mids** for vocals or **Highs** for hats. Stage uses the smoothed master spectrum when available.

Under **Add effect**, choose **spiral** and then **bloom**. The bass widens the zoom, and the rotation swings over 16 beats. Both effects stay inside the mask. Check the packed frame before pressing **Take**.

## Put your webcam in the picture

A webcam is a layer like any other. Selecta turns a camera on only when you click.

1. In **Visuals → Layout**, choose **Add layer → Webcam**. The camera opens in **Preview**, and only you see it. If Program already has a webcam layer, the camera waits for **Go live**.
2. Move and resize the layer. Pick a **Shape**, then use **Zoom**, **Left/right** and **Up/down** to frame yourself.
3. Press **Take & show webcam** to put the camera in Program. It appears on every active output, including a direct stream.

| Control                 | What it does                                                                                                                               |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| **Camera**              | Which camera to use. A phone or virtual camera appears here if Windows lists it.                                                           |
| **Shape**               | **Full**, **Rounded**, **Round**, or **Logo** for the outline of a PNG or WebP you imported.                                               |
| **Mirror the camera**   | Off by default, so viewers can read your shirt.                                                                                            |
| **Border** and **Glow** | A line and a light around the shape, in Selecta's colour, the playing deck's or your own. The glow follows the bass.                       |
| **Green screen**        | Makes your backdrop clear. Pick its colour with the dropper, then raise **Strength** until the backdrop is gone. It needs a graphics card. |

**Opacity**, **Opacity follows**, **Blend**, **Mask** and **Effects** work as they do on a clip. For Orbit, select a surface and set **Content** to **webcam**. One camera can fill several surfaces, each with its own crop. **Next**, **Auto** and clip cues leave the webcam layer alone. Only **Take** shows it: a layout with a webcam waits in **Preview**.

**Camera on · Turn off** stays in view while the camera is on, also when **Visuals** is closed. It reads **Camera live** once Program has a webcam layer. Turning it off stops the camera itself. It also turns off when neither Preview nor Program has a webcam layer. After a restart the camera is off, and **Camera off · Go live** turns it on if Program has a webcam layer. **Turn on when Selecta starts, if Program shows it** changes that.

| Selecta says                            | What to do                                                                                               |
| --------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| **No camera found**                     | Plug one in.                                                                                             |
| **Another program is using the camera** | Close it there. Selecta tries again every three seconds. An OBS camera source counts as another program. |
| **Windows blocks the camera**           | Press **Open camera settings**, allow desktop apps, then **Try again**.                                  |
| **Camera unplugged**                    | Plug the same camera in and it returns. Selecta never switches to another camera by itself.              |
| **No picture from the camera**          | Check the cable.                                                                                         |
| **Picture is dark**                     | Check the lens cover.                                                                                    |

When pictures stop, the layer fades out after one second, so OBS never holds a frozen face. On an Orbit surface the standard show plays there instead.

Camera pictures are at most 1280 pixels wide, 30 a second. A webcam usually lags the sound a little. If you see it, add a **Sync Offset** to the audio in OBS under **Advanced Audio Properties**. If the picture flickers under room lights, set 50 or 60 Hz in Windows' camera settings.

**Without Selecta's layer:** you can instead put a camera source in OBS under a transparent Stage. That gives full camera quality and OBS's own filters. It stays out of Preview and Take, does not move with the music, and keeps the camera from Selecta.

## Waveforms

**Stream** shows a waveform for every track in the mix, in the colour of its deck. Bass is deep and wide, highs are nearly white. The music passes through a soft light in the middle, and the played part is dimmer. The decks on your own screen keep their own look.

Each deck has a fixed lane in deck order: two or four as in your view, more if a track sits on a deck beyond them. A lane fades in when its deck plays with the fader up. It fades out two seconds after the track left the master, so a short cut does not show. An empty lane shows nothing. Every lane has the same height, however many play. Private tracks never appear.

In **Layout**, select the layer:

| Setting         | What it does                                                                       |
| --------------- | ---------------------------------------------------------------------------------- |
| **Display**     | **Stream · mix** for all decks, **Stream · one deck** or **Standard** for one.     |
| **Background**  | A dark backing. 0% by default, 100% for **Standard**.                              |
| **Alignment**   | Where the lanes stand in the layer. **Fill** stretches them over its whole height. |
| **Track names** | Title and artist at the start of each lane. Off by default.                        |
| **Name size**   | 65% to 150%.                                                                       |

Older layouts get the new look with names off. The credits block of the first **Stream** layouts is gone, unless you had moved or resized it.

## Who is on stage

**Stream** shows a tile for every DJ in the room, or for you when you play alone. A DJ with a public logo on [VRDex](Connections.md#find-the-lineup-or-show-a-room-picture) gets the logo with the name below it, or the profile picture if there is no logo. Everyone else gets their name, large and in their own colour. Listeners never appear, and neither does a nickname you gave someone.

The board has room for eight. With more DJs, those with a playing deck come first. The tiles stay where they are and only fade when the DJs change. A DJ whose connection drops keeps the tile for four seconds.

**DJs** beside **Room link** in the scene switches hides the tiles or adds them to any other picture, Orbit's front screen included. In **Layout** they are the layer **DJs**, which you can move and resize.

A logo can be wide, tall or square, with a clear or a flat background. Dark logos get a light tile. Selecta reads each one once and shows the name if that fails.

## Manual source setup

For the web page, without Selecta's connection to OBS:

1. Open **File → Settings → OBS & visuals → Advanced**. Under **Stage page for OBS**, press **Start stage**.
2. Choose **Full frame** or **Orbit**, set title visibility, then press **Copy stage address**. Paste a fresh address into OBS after changing these options. Existing sources keep their previous settings.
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

`size` sets the frame (default `[1280, 720]`). Orbit packs four pillar TVs, a rotated front screen, a laptop, four decks and a ring into a 1920 × 1080 frame. The gutters stay black. Keep the last layer, `dmx`, clear for [lighting](#orbit-lighting).

Each zone:

| Key                                      | Meaning                                                                                                                                                                                                                     |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`                                     | Unique name, letters, digits, `-` and `_`.                                                                                                                                                                                  |
| `rect`                                   | `[x, y, width, height]` in frame pixels from the top left, before rotation.                                                                                                                                                 |
| `uv`                                     | Instead of `rect`: `[u0, v0, u1, v1]` as Unity UVs (origin bottom left).                                                                                                                                                    |
| `rotate`                                 | Degrees about the zone's centre. At 90 or 270 the content is drawn at height × width, so a `waveform` with `rotate: 270` scrolls downward.                                                                                  |
| `flip`                                   | `"h"`, `"v"` or `"hv"`, for surfaces whose UVs are mirrored.                                                                                                                                                                |
| `inset`                                  | Dark gutter inside the zone in pixels (default 6).                                                                                                                                                                          |
| `content`                                | `djs`, `deck`, `waveform`, `ring`, `clip`, `text`, `image`, `blank`. `shader` draws a live shader. `webcam` shows the DJ's camera. `show`, `spectrum`, `wash` and `mirror` draw music-driven graphics. `video` is reserved. |
| `deck`                                   | `1`–`16`, `"loudest"` or `"loudest2"` (ranked by post-fader level, with a margin so zones do not flicker). A deck number beyond the decks in use draws a dim card.                                                          |
| `beats`                                  | Waveform length in beats (`waveform` default 16, the strip in `deck` default 8).                                                                                                                                            |
| `scroll`                                 | `waveform` only: `"left"` (default) or `"down"` (upright zone, music moving downward).                                                                                                                                      |
| `waveStyle`                              | `waveform` only: `"mix"` for a lane per deck, `"stream"` or `"standard"` (default) for one deck.                                                                                                                            |
| `waveAlign`, `waveBackground`            | `waveform` only: `"center"` (default), `"top"`, `"bottom"` or `"fill"`, and a dark backing from 0 to 1.                                                                                                                     |
| `trackNames`, `titleScale`               | `waveform` only: `true` to show title and artist, and their size from 0.65 to 1.5 (default 1).                                                                                                                              |
| `part`, `parts`                          | `ring` only: the zones of one logical strip, numbered from 0, left to right (default `parts` 2). Each zone shows its piece; the pieces join into one band. A continuous crest travels around the room over 32 beats.        |
| `titles`                                 | `deck` only: `"audible"` (default; a title appears once that deck has been heard, so a cued track is not spoiled), `"always"` or `"never"`. Private tracks always show **ID**.                                              |
| `text`                                   | `text` only: up to 80 characters.                                                                                                                                                                                           |
| `src`                                    | `image`: a `.png`, `.jpg` or `.webp` file in the `Stage` folder. `clip`: a video file in `Stage/media`.                                                                                                                     |
| `scene`                                  | `shader` only: `auto` (default, the Director) or a scene in `src/shader/scenes`. A name Selecta does not know also gives you the Director. `part` and `parts` cut one picture across screens.                               |
| `shape`                                  | `webcam` only: `full` (default), `rounded`, `round` or `logo`. `logo` takes the outline of the PNG or WebP in `src`.                                                                                                        |
| `zoom`, `panX`, `panY`, `mirror`         | `webcam` only: 1 to 4, then -1 to 1 for the crop, and `true` to mirror.                                                                                                                                                     |
| `border`, `borderColor`, `glow`          | `webcam` only: line width from 0 to 0.1 of the short side; `selecta`, `deck` or a colour; glow from 0 to 1.                                                                                                                 |
| `key`, `keyStrength`                     | `webcam` only: the backdrop colour to remove, such as `#00b140`, and how much of it from 0 to 1 (default 0.4).                                                                                                              |
| `effects`                                | For clips, images and webcams, choose `off` (default), `pulse`, `prism` or `impact`.                                                                                                                                        |
| `stack`                                  | Up to six passes in order, chosen from `bloom`, `zoom`, `spiral`, `radial`, `mirror` and `mono`.                                                                                                                            |
| `mask`                                   | A PNG or WebP alpha mask, or a WebM brightness mask. Set `invertMask` to reverse a video mask.                                                                                                                              |
| `opacity`, `opacityBand`, `opacityDepth` | Maximum opacity from 0 to 1, the band (`off`, `bass`, `mid`, `high`, `energy`) and the fraction that fades in silence. Defaults are 1, `off` and 0.75.                                                                      |
| `intensity`                              | Effect strength from 0 to 1. The default is 0.65 for footage and 1 for `shader`.                                                                                                                                            |
| `flashes`                                | Set to `true` to add brief highlights. Defaults to `false`.                                                                                                                                                                 |
| `color`                                  | `blank` only: fill colour, default black.                                                                                                                                                                                   |

A layout never says which camera you use, so you can share it.

A mistake in a layout (bad JSON, a zone outside the frame, a repeated id) is shown on the page in words instead of a blank frame.

## Rehearsal

Add `&demo=1` to a preset address for a silent 64-beat loop. The fabric narrows during the build and opens into an iris at the drop. Add `&beat=28` to hold the build or `&beat=32.5` to inspect the drop. Remove both parameters before the set.

## Orbit lighting

Choose **Visuals → Orbit → DMX**. Take an Orbit layout to Program and send that picture to the world. On the world's lighting desk, select **DMX** and enable the banks you want to use. Back in Selecta, choose a look and click **Send DMX**.

The lighting desk reads the packed video. It accepts room motion, laser motion, laser grouping, palette, cycle length and separate levels for the room and lasers. **Send DMX** puts those values into the picture. It cannot tell you whether a world is receiving them. The video needs to reach the receiver uncropped.

If the venue provides a [lighting profile](Lighting.md) and a matching receiver, choose **Add lighting profile** while stopped. Extra controls follow the world until you change them. **Release** hands a control back to the venue.

While sending, each change goes straight to Program. **Save look** keeps the settings in this profile. A saved look never starts output. **Stop DMX** is also available from the decks. Stopping or losing the signal returns lighting to the world's own settings. A zero level can shift during video compression. Use the venue's own controls to turn lights off.

The [video patch](../src/dmx-profile.json) lists the 13 cells, selector values, heartbeat and palettes. Selecta writes the cells after effects and fades. Private previews and recording playback do not send lighting.

## Orbit laptop

In **Visuals → Orbit**, choose the **Selecta window** tile under **Laptop**, then **Take & share window**. On Windows the live Orbit source fits the main Selecta view into the laptop, including your library, private titles and settings. Other apps stay out. The in-app monitors show a placeholder to avoid a repeating picture. Press **Stop sharing window** to switch the laptop back to DJ view. Restarting Selecta also stops sharing.

**DJ view** draws four scrolling waveforms, four decks and a mixer above a simulated library. It uses deck positions, levels and playback state. Library entries are fictional and no window capture is needed. **Deck track cards** changes the four deck screens independently. In **Layout**, select one or more of those screens to adjust artwork width, title size and the number of title lines. Set artwork width to zero for text alone. Cards reveal details once a track is heard and hide private tracks. The loading DJ appears when multiple DJs are in the room. **Track list** changes only the laptop and keeps its title policy.

The static source defaults to DJ and VJ views side by side. For manual OBS compositing, choose **Selecta window via OBS** and paste the updated address. Put a **Window Capture** restricted to Selecta below Stage. Fit the capture into a 512 × 300 box at x 0, y 780. Leave the rest of the background black. Check a local recording after minimizing or reopening Selecta. Any dialog in the captured window could appear on screen.

The Full frame and Orbit choices use built-in layouts, leaving profile edits untouched. A URL with `?layout=orbit` continues to use the profile file. Set `titles=off` to hide automatic titles on that source. This affects the picture only. It cannot redact text in a window capture or clip.

## Clips

A `clip` zone loops a video from `Stage/media`, muted (the stream's audio is the DJ mix), cropped to fill the zone. Orbit's optional loop expects `laptop.webm`; until the file is there it shows "put laptop.webm in Stage/media". Selecta does not supply clips.

In **Visuals**, open **All media** or a bank under the live picture. On Orbit, select a screen or group such as **Pillars** first. A click on a clip or image shows it at once. **Effects** shows how many selected screens contain footage. You can also select individual screens in **Layout**.

**Pulse** pushes in with the kick and drifts with the mids. **Prism** separates colors on bright hits. **Impact** pulls in during a build and sends a zoom echo out on the drop. Effects and **Intensity** reach the output at once. Changing an effect stops Auto. Switching clips keeps the effect on that screen.

**Beat highlights** starts off. Enabling it adds brief highlights on strong downbeats or drops, which can affect photosensitive viewers. Choose **Off** to clear the effect and the highlights.

Use WebM (VP9). H.264 in OBS's browser source has not been checked. To convert a clip and drop its sound:

```
ffmpeg -i gameplay.mp4 -an -c:v libvpx-vp9 -b:v 2M -vf scale=1024:-2 laptop.webm
```

## Calibrating a world

Add `?test=1` (for example `...?layout=orbit&test=1`). Every zone is drawn as a coloured box with its id, rotation, flip and size, a yellow block in its top-left corner and an arrow pointing to its top. In the world, adjust the layout until every label reads upright and the yellow block sits top left on its surface.

`?demo=1` draws four made-up decks without Selecta, in any browser, to try layouts.

## What a deck zone shows

On a small zone (under 150 px high or 240 px wide, such as Orbit's 212 × 116 CDJ screens): the deck colour, a big BPM, an AIR / PLAY / CUE / STOP block and a thick progress bar. On larger zones: a deck-colour band, a jog ring whose white segment turns at 33⅓ rpm with the track (cover art in the centre, a halo while playing), the BPM large with the key beside it, one title line, a PLAY / CUE / STOP pill, a progress bar and a short scrolling waveform.
