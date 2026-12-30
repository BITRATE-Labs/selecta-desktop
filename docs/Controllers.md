# Controller profiles

Selecta connects automatically when you plug in a recognized USB controller. Choose the device for your speakers and headphones in **Audio**.

| Compatibility | Controllers |
| --- | --- |
| Verified on hardware | [DDJ-FLX10](DDJ-FLX10.md) |
| Built in, awaiting hardware confirmation | DDJ-FLX4, DDJ-FLX6, DDJ-FLX6-GT |
| Preliminary profiles in development | DDJ-FLX2, DDJ-GRV6, DDJ-400, DDJ-1000, [XDJ-AZ](#xdj-az) |
| Preliminary [Denon DJ](#denon-dj) profiles | MC7000, MCX8000, DN-MC6000, MC6000MK2, PRIME 4, PRIME 4+, SC LIVE 4 |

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

| Controller | Setup | Browse and pads |
| --- | --- | --- |
| [MC7000](https://cdn.inmusicbrands.com/denondj/MC7000/MC7000-UserGuide-v1.1.pdf#page=7) and [MCX8000](https://cdn.inmusicbrands.com/denondj/MCX8000/MCX8000-UserGuide-v1.1.pdf#page=14) | On MC7000, choose the connected USB port and set inputs to USB. On MCX8000, choose PC. | Turn Select/Load to browse. Press it on the same deck to confirm a replacement. Cue, Roll, Slicer and Sampler select Hot Cue, Beat Loop, Beat Jump and Sampler. |
| [DN-MC6000](https://cdn.inmusicbrands.com/denondj/legacy/dnmc6000/DN-MC6000_ownersmanual.pdf#page=26) and [MC6000MK2](https://cdn.inmusicbrands.com/denondj/MC6000Mk2/MC6000MK2_ENGLISH.pdf#page=23) | On the original, choose PC MIX and MIDI channels 1 to 4. Set the outer strips to MIDI and the middle pair to USB/MIDI. On MK2, choose PC. | Turn and press the selector. Each deck has four Hot Cues and four sampler buttons. |
| PRIME 4, PRIME 4+ and SC LIVE 4 | Choose Computer Mode. If you see multiple MIDI ports, use Control Surface. | Turn and press the selector. Hot Cue, Loop or Roll, and Slicer select Hot Cue, Beat Loop and Beat Jump. |

**Back** cancels a load. Standalone playback, displays and automatic audio routing are outside these profiles. Selecta sends only transport and mode lights to PRIME. PRIME 4+ provisionally shares the PRIME 4 controls. See the [MIDI references](ORIGINS.md#denon-dj-controllers).

## Browse and load

If the deck is playing through Master, turn the selector to choose **Load**, **Mute & load** or **Cancel**, then press it. **Mute & load** lowers the channel fader to zero. The selector starts on **Cancel**. Back or Escape also cancels.

A deck cut from Master can load immediately. To confirm every replacement of a playing track, turn off **Skip load confirmation for decks off Master** under **Settings › Decks**.

Turn Browse to select a track and press its deck's Load button. In a list sorted by **#**, the next track is then selected. **Select the next track after loading** in Settings, Controller turns this off. Use **MIDI Learn** for [a spare fader or another controller](MIDI%20Learn.md). The replacement takes over from the original. Fader start is off by default.

## DDJ-FLX4

- The default decks are 1 and 2. The pads address the first page of Hot Cue, Pad FX, Beat Jump and Sampler. Shift selects Keyboard, Pad FX 2, Beat Loop and Key Shift.
- Press Smart CFX to turn the current channel effect off or back on. The first press from Off selects Filter. Hold Shift and press Smart CFX to cycle through effects. The lamp stays on while any effect is selected, including Filter.
- In Beat Jump, the default pad pairs jump back and forward by 1, 4, 16 and 64 beats. Press pad 5 to jump back 16 beats or pad 6 to jump forward 16 beats. Shift reverses the direction.
- The Cue/Loop Call arrows follow the same stops as the deck arrows. All marker types are on by default, including auto cues. Choose the stops in **Settings → Decks**. Shift steps through hot cues only.
- Smart Fader has no automatic mixing action. You can assign its button in MIDI Learn.
- The controller uses the same start messages for channel and crossfader moves. Replacing the crossfader also blocks both channels' fader starts.

## DDJ-FLX6 and FLX6-GT

- Deck Select switches to decks 3 and 4 by default. Shift + Sync realigns the follower. The pads address the first page of Hot Cue, Pad FX, Beat Jump, Sampler, Keyboard, Key Shift and Beat Loop.
- In Sampler mode, channel 4's fader and headphone cue control samples. Trim, EQ, Color and fader start for that strip are inactive. Selecta starts in Deck 4 until the switch sends its position. After connecting, move the switch with the fader down.
- Use the normal tempo fader on decks 2 and 3. The manufacturer lists the same shifted address for both, so the profile ignores that combination.
- Both Beat FX groups control Selecta's shared effect. Merge FX, Jog Cutter, SP Scratch, crossfader start and Shift + Memory deletion have no factory action.

For jog screens, dual layers, part controls and the channel meter test, see [DDJ-FLX10](DDJ-FLX10.md).
