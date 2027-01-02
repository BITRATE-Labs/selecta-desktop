# Controller profiles

Selecta connects automatically when you plug in a recognized USB controller. Choose the device for your speakers and headphones in **Audio**.

| Compatibility                                                           | Controllers                                                                                                       |
| ----------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Tested on hardware                                                      | [DDJ-FLX10](DDJ-FLX10.md)                                                                                         |
| Mapped, not tested on hardware yet                                      | DDJ-FLX2, DDJ-FLX4, DDJ-FLX6, DDJ-FLX6-GT, DDJ-GRV6, DDJ-400, DDJ-1000, [XDJ-AZ](#xdj-az)                         |
| Mapped, not tested on hardware yet: [Denon DJ](#denon-dj)               | MC7000, MCX8000, DN-MC6000, MC6000MK2, PRIME 4, PRIME 4+, SC LIVE 4                                               |
| Mapped, not tested on hardware yet: [Traktor Kontrol](#traktor-kontrol) | S2 MK3, S4 MK3                                                                                                    |
| Mapped, not tested on hardware yet: [Numark](#numark)                   | Mixtrack Platinum FX, Mixtrack Pro FX, Mixtrack Go, NS4FX, DJ2GO2 Touch, Party Mix, Party Mix MKII, Party Mix III |

## Connect

Open **File → Controller settings**. Auto-connect uses one recognized controller. If Windows lists several or gives yours a generic name, open **MIDI ports**. Choose the input, select the model if prompted, then choose its light output or **Input only**. **Apply ports** saves the choice. **Auto-detect** returns to automatic selection.

The DDJ-FLX6-GT uses the DDJ-FLX6 profile. You can also use [MIDI Learn](MIDI%20Learn.md) for other controllers.

## Assign decks and check physical positions

Use **Deck Select → Edit assignments** to set the software deck for each physical hand and mixer channel. Each hand can cycle through its own list of decks 1–8. See [Assigning controller sides to decks](Controller-routing.md) for a four-channel example, room behavior, and how the Catch and Instant indicators work.

## Test the controls

If a control doesn’t respond, open **Check controls** and pause playback if prompted. Tap and release a pad. You should see one press and one release without moving a deck. To check the lights, pick a deck and look at the controller. Select **Clear** when you finish.

## Preliminary profiles

The Windows and browser apps share these mappings. Each includes Play, Cue, Sync, jog wheels, tempo, channel faders, EQ, headphone cue, pads and basic lights. These controls have been tested with MIDI messages. Physical jog response, lights and audio routing still need checking on each model.

- **DDJ-FLX2** controls two decks. Load tracks from the library on screen.
- **DDJ-400** adds browsing, loading, loop controls and cue recall on two decks.
- **DDJ-GRV6** controls four decks. In Stems mode, pads 1 to 3 toggle vocal, instruments and drums. Pads 5 to 7 toggle their FX sends. Groove Circuit is unassigned.
- **DDJ-1000** controls four decks and both pages of Hot Cues. The jog displays and DDJ-1000SRT are outside this profile.

## XDJ-AZ

Connect by USB. On the XDJ-AZ, press **Source**, select **Software Control**, then press **Load** for each deck you want to use. Loading music from another source takes that deck out of software control. [AlphaTheta’s setup guide](https://downloads.support.alphatheta.com/manuals/all-in-one-dj-systems/XDJ-AZ/html/en/000COV_en/Using_DJ_software/Using_DJ_software.htm?rhtocid=_28) covers the Windows audio driver. Select your audio outputs separately.

- Turn the selector to browse tracks. Press **Load** on the destination deck. Hold **Shift** while turning to zoom the waveforms.
- Beat Jump moves four beats, or 16 with **Shift**. The 4 and 8 Beat buttons loop those lengths. The pads follow Hot Cue, both Beat Loop and Beat Jump pages, Key Shift and Pad FX. The Slip Loop bank sends Pad FX to third-party software.
- The jog displays show the playback position and cue marker. Selecta sends deck and pad lights. The XDJ-AZ controls its own jog rings and Deck Select lights.

Key Sync and Booth level work in the desktop app. Selecta leaves Gate Cue, microphone switches and effects without a matching control unassigned. The profile sends no track titles or waveforms to the main display and still needs testing on hardware.

## Denon DJ

Connect by USB, then choose your speaker and headphone outputs in **Audio**. If Windows needs a driver, use [Denon DJ downloads](https://www.denondj.com/downloads). Selecta listens for control movements after connection. Check the faders, jog direction and lights in **Check controls** before playing. These four-deck profiles have only been tested with simulated MIDI.

| Controller                                                                                                                                                                                           | Setup                                                                                                                                     | Browse and pads                                                                                                                                                 |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [MC7000](https://cdn.inmusicbrands.com/denondj/MC7000/MC7000-UserGuide-v1.1.pdf#page=7) and [MCX8000](https://cdn.inmusicbrands.com/denondj/MCX8000/MCX8000-UserGuide-v1.1.pdf#page=14)              | On MC7000, choose the connected USB port and set inputs to USB. On MCX8000, choose PC.                                                    | Turn Select/Load to browse. Press it on the same deck to confirm a replacement. Cue, Roll, Slicer and Sampler select Hot Cue, Beat Loop, Beat Jump and Sampler. |
| [DN-MC6000](https://cdn.inmusicbrands.com/denondj/legacy/dnmc6000/DN-MC6000_ownersmanual.pdf#page=26) and [MC6000MK2](https://cdn.inmusicbrands.com/denondj/MC6000Mk2/MC6000MK2_ENGLISH.pdf#page=23) | On the original, choose PC MIX and MIDI channels 1 to 4. Set the outer strips to MIDI and the middle pair to USB/MIDI. On MK2, choose PC. | Turn and press the selector. Each deck has four Hot Cues and four sampler buttons.                                                                              |
| PRIME 4, PRIME 4+ and SC LIVE 4                                                                                                                                                                      | Choose Computer Mode. If you see multiple MIDI ports, use Control Surface.                                                                | Turn and press the selector. Hot Cue, Loop or Roll, and Slicer select Hot Cue, Beat Loop and Beat Jump.                                                         |

**Back** cancels a load. Standalone playback, displays and automatic audio routing are outside these profiles. Selecta sends only transport and mode lights to PRIME. PRIME 4+ provisionally shares the PRIME 4 controls. See the [MIDI references](ORIGINS.md#denon-dj-controllers).

## Traktor Kontrol

Connect the S2 MK3 or S4 MK3 by USB in its normal mode and close Traktor. Then choose your speaker and headphone outputs in **Audio**: channels 1 and 2 are Main, 3 and 4 are headphones. These controllers use USB HID instead of MIDI. They appear in **MIDI ports** with **(HID)** after the name, and MIDI Learn, Deck Select and **Check controls** work as with any other profile. Both have only been tested with simulated reports.

| Control                           | Action                                                 |
| --------------------------------- | ------------------------------------------------------ |
| Play, Cue, Sync, REV, FLX         | Play, Cue, Sync, reverse while held, slip              |
| Keylock (S2), Master (S4)         | Key Lock, tempo master                                 |
| Jog wheel                         | Scratch from the top, nudge from the rim               |
| Browse                            | Turn to browse, press to load that side                |
| Loop                              | Press for a 4-beat loop, turn to halve or double it    |
| Move                              | Jump 4 beats                                           |
| Hotcues, Samples                  | Hot Cue and Sampler pads. Shift and a pad clears a cue |
| FX Select 1 to 4 on S2            | Filter, Space, Dub Echo, Crush                         |
| Filter and FX Select 1 to 4 on S4 | Filter, Space, Dub Echo, Crush, Noise                  |
| List view                         | Back                                                   |
| Deck buttons, JOG (S4)            | Deck 1 to 4, touch scratching on or off                |

Gain, EQ, the filter knob, channel faders, the crossfader, tempo and channel cue control the same things in Selecta. On the S2 so do Cue Mix and the sample level. Main, booth and headphone volume act inside the controller.

Turntable mode, wheel motors and rings, displays, level meters, FX units, external inputs, the crossfader switches on the front, Grid, Quantize, Mic, Rec, Mute and Stems have no factory action. The S2 MK3 also has a MIDI mode, entered by holding the left FLX button while connecting. It has no profile. Use MIDI Learn there. See the [report references](ORIGINS.md#traktor-kontrol-controllers).

## Numark

Connect by USB, then choose your speaker and headphone outputs in **Audio**. The built-in audio interface usually has the speakers on outputs 1 + 2 and the headphones on 3 + 4. If a jog wheel moves the track too far or not far enough, choose **Measure a turn** under **Jog sensitivity**. These profiles have only been tested with simulated MIDI.

Every model has Play, Cue, Sync, jog wheels, tempo, volume, crossfader, headphone cue, headphone level, Browse, Load, hot cue pads and button lights.

| Controller                  | Decks | Also mapped                                                                                                     | Pads                                                                     |
| --------------------------- | ----- | --------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| Mixtrack Platinum FX, NS4FX | 4     | Gain, EQ, filter, pitch bend, Key Lock, tempo range, loop buttons, main level, cue mix, Scratch and deck switch | Eight. Cue, Auto Loop and Sampler select Hot Cue, Beat Loop and Sampler. |
| Mixtrack Pro FX             | 2     | The same, without the deck switch                                                                               | Eight, as above                                                          |
| Party Mix MKII              | 2     | Gain, two-band EQ, filter, main level                                                                           | Four. Cue, Loop and Sampler.                                             |
| Party Mix                   | 2     | Gain, two-band EQ, main level, cue mix                                                                          | Four. Cue, Loop and Sampler.                                             |
| Party Mix III               | 2     | EQ, filter, search with Shift and the jog wheel                                                                 | Four. They follow the pad mode chosen on screen.                         |
| Mixtrack Go                 | 2     | Filter, search with Shift and the jog wheel                                                                     | Four. They follow the pad mode chosen on screen.                         |
| DJ2GO2 Touch                | 2     | Main level                                                                                                      | Four. Cue, Auto Loop, Manual Loop and Sampler.                           |

- **Shift + Cue** on the Mixtrack Platinum FX and Pro FX selects Beat Jump. On the NS4FX, Slicer selects Beat Jump, Pitch Play selects Key Shift and Roll selects Beat Loop.
- In Fader Cuts the controller moves the crossfader itself. Selecta ignores its pads there, and in Scratch Banks and Effects.
- The Party Mix has no touch sensor. Its jog wheels bend a playing track and search a paused one, but do not scratch.
- Effect controls, the jog displays, level meters, Tap, Fade FX, Acapella and Instrumental have no factory action. On the NS4FX, the crossfader assign switches have none either.
- The main level knob of the Party Mix III and Mixtrack Go is unassigned.

The Party Mix Live, Mixtrack Platinum, Mixtrack Pro 3, NS6II and Mixstream Pro have no profile. Use [MIDI Learn](MIDI%20Learn.md). See the [MIDI references](ORIGINS.md#numark-controllers).

## Browse and load

If the deck is playing through Master, turn the selector to choose **Load**, **Mute & load** or **Cancel**, then press it. **Mute & load** lowers the channel fader to zero. The selector starts on **Cancel**. Back or Escape also cancels.

A deck cut from Master can load immediately. To confirm every replacement of a playing track, turn off **Skip load confirmation for decks off Master** under **Settings › Decks**.

Turn Browse to select a track and press its deck's Load button. In a list sorted by **#**, the next track is then selected. **Select the next track after loading** in Settings, Controller turns this off. Use **MIDI Learn** for [a spare fader or another controller](MIDI%20Learn.md). The replacement takes over from the original. Fader start is off by default.

## DDJ-FLX4

- The default decks are 1 and 2. The pads address the first page of Hot Cue, Pad FX, Beat Jump and Sampler. Shift selects Keyboard, Pad FX 2, Beat Loop and Key Shift.
- Press Smart CFX to turn the current channel effect off or back on. The first press from Off selects Filter. Hold Shift and press Smart CFX to cycle through effects. The lamp stays on while any effect is selected, including Filter.
- In Beat Jump, the default pad pairs jump back and forward by 1, 4, 16 and 64 beats. Press pad 5 to jump back 16 beats or pad 6 to jump forward 16 beats. Shift reverses the direction.
- The Cue/Loop Call arrows follow the same stops as the deck arrows. All marker types are on by default, including auto cues. Choose the stops in **Settings → Decks**. A memory cue you reach becomes the deck’s Cue point. Shift steps through hot cues only.
- Smart Fader has no automatic mixing action. You can assign its button in MIDI Learn.
- The controller uses the same start messages for channel and crossfader moves. Replacing the crossfader also blocks both channels' fader starts.

## DDJ-FLX6 and FLX6-GT

- Deck Select switches to decks 3 and 4 by default. Shift + Sync realigns the follower. The pads address the first page of Hot Cue, Pad FX, Beat Jump, Sampler, Keyboard, Key Shift and Beat Loop.
- In Sampler mode, channel 4's fader and headphone cue control samples. Trim, EQ, Color and fader start for that strip are inactive. Selecta starts in Deck 4 until the switch sends its position. After connecting, move the switch with the fader down.
- Use the normal tempo fader on decks 2 and 3. The manufacturer lists the same shifted address for both, so the profile ignores that combination.
- Both Beat FX groups control Selecta's shared effect. Merge FX, Jog Cutter, SP Scratch, crossfader start and Shift + Memory deletion have no factory action.

For jog screens, dual layers, part controls and the channel meter test, see [DDJ-FLX10](DDJ-FLX10.md).
