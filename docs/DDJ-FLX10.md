# Using the DDJ-FLX10 with Selecta 0.6

Open **Selecta** from Start or extract the Windows ZIP to a writable folder and open **Selecta.exe**. The separate Practice copy keeps its MIDI ports closed. The profile has been used on a real FLX10. Check lights, displays and audio routing at low level before relying on them. When the controller connects, Selecta asks it for every fader, knob and switch position, so the crossfader assign switches and input selectors start where they are on the hardware.

## Channel meters

The four strip meters receive independent pre-fader levels over MIDI (CC 02 on channels 1 to 4). Selecta stops sending a strip's level when it receives the external input selection. Each computer input restores that meter. USB audio output pairs and MIDI meters are set up independently.

To check the lights, select USB for all four inputs and open **Check controls → Sweep meters**. Look for one rise and fall per channel in mixer order, 3, 1, 2, 4. **Stop sweep** clears the meters. Disconnecting or changing away from USB interrupts the check. A completed run submits 132 samples and four resets to the MIDI driver. Verify the response on the hardware.

## Connect and check the signal

1. Connect the controller by USB and select your computer on the channel inputs. In **File → Controller settings**, leave **Auto-connect** on. **Input + lights** means the app opened the input and the feedback port. If another application such as Rekordbox holds the port, Selecta says so and connects by itself within a couple of seconds of that application closing.
2. For multiple devices or a different Windows name, expand **MIDI ports**. Pick the input, choose DDJ-FLX10 if prompted and select its matching output, or choose **Input only**. Click **Apply ports**. The app remembers that selection and waits if the selected port is missing. **Auto-detect** restores automatic matching.
3. Click **Check controls**. Music keeps playing, but the lights show a test and your controller can’t move the mix. Move one knob, try Play and change layers. **Messages** shows the incoming bytes and factory action before MIDI Learn. Try each **Deck lights** button and compare the selected deck's pads, cue, Play and meter with the controller. **Clear** restores ordinary feedback. These presses stay out of the mix.
4. For a silent pad test select **Beat Jump** in the window and on the controller. Tap and release each pad once. The grid follows the latest deck, page and Shift state and uses your saved jump amounts. Check both pages and hold Shift for the reverse layout. The app distinguishes a complete tap, a held pad, an interrupted press, an extra release and a suppressed repeat. **Reset taps** clears the counters. **Save local log** writes the latest 4,096 messages and tap counts to **Data/Checks**. Only a manual save creates that log. Choose **Finish check** before playing.
5. Expand **Fader start and jog sensitivity**. Click **Measure a turn**, rotate one wheel exactly once in one direction and click **Use turn**. **Cancel** keeps the previous value. Your controller can’t move the mix during measurement. The initial 3,600 counts are an estimate. A revolution represents 1.8 seconds at normal speed.
6. Choose the audio route below. Load two of your tracks. Test the cue with the channel fader closed. Check the four faders and the centered Color knobs. Start with fader start off. You decide when to press Play.

## Route the audio

**WASAPI.** Choose the master device in **Audio**. The master uses 1 + 2. For private cue select another exposed pair or an independent endpoint. With just one stereo pair you can practice on the master. The app flags the missing separate cue.

**ASIO.** If you already have a compatible Windows driver, choose it under **Audio > Audio driver** while stopped. It opens with your last pairs, or master on 1 + 2 and cue on 3 + 4 for a four-output FLX10. Read your driver's channel names. Assign different stereo pairs for **Master**, **Headphones** and optionally **Booth**. Leave a destination off if the driver does not expose it. Begin with the driver’s default buffer. Click **Open ASIO outputs** to apply a change. An output change interrupts audio.

The last output pairs and buffer return with the same driver, version, rate and output list. **Reset patch** restores defaults. ASIO opens on connection only if you chose **Always** for this controller. Physical inputs never reopen by themselves. The FLX10 cue pair still needs a listening check. If the driver stops while the controller stays connected, **Always** reopens it once. If it stops again within a minute, Selecta asks. Test a closed channel in headphones and listen at the master and booth as well. Check for any direct monitoring or duplicated hardware gain before raising levels.

The mixer runs at 48 kHz. You can leave a supported interface at 44.1 kHz. The app converts all three output pairs together. At 44.1 kHz the conversion adds 1.5 ms before driver and hardware buffering. Check the total delay on the physical setup using the equipment checklist.

### External audio in offline practice

Only assign **isolated** line or mic channels exposed by the driver. Avoid a master return or a signal already heard through the hardware. Open **Local line and mic inputs**, select the physical sources, then choose **Open ASIO with inputs**. A channel receives its selected line pair in the middle input position. Both computer positions use the local app deck. The line/phono switch on channels 3 and 4 identifies the hardware source. The app does no phono preamplification. Switching away from a playing edit leaves its transport running.

The mic opens muted. The controller's mic switch also opens a Windows microphone you chose in **Audio**. If the switch is already up when the controller connects, flip it off and on. Use **Off**, **On** or **Talkover**. Talkover reduces the music by about 12 dB while selected. The two mic EQ knobs act on the assigned microphone. Set software mic level in **Audio**. Booth has its own level before the master knob. MIDI alone cannot supply an audio feed.

**Master WAV** captures audible external inputs. To use local replay or play with a friend, press **Clear inputs** and reopen the outputs first. An unassigned line selection keeps the app deck audible and gives a warning. An unavailable mic target shuts off the previous Beat FX send.

## Assign the four channels

Choose **MIDI → Deck Select → Edit assignments**. The channel menus follow the numbers printed on the controller. Choose 5, 8, 1 and 4 to put decks 5 and 1 under the left hand and decks 8 and 4 under the right. See [Assigning controller sides to decks](Controller-routing.md) for longer sequences, sharing and pickup.

## Find a track and start it

Turn **Browse** in the active library pane. Shift + turn zooms the waveforms in (clockwise) or out, one step per click. **Back** steps out from tracks to playlists and, when the library is split into several views, to the views themselves, where Browse moves between them. Press Browse to go back in one level at a time, or to load the highlighted track on that side’s selected deck. An outline shows which list the knob is driving. **View** toggles the library. Hold View for a larger library. **Shift + Back** and **Shift + View** move between panes.

Browse always controls the library while a track is loading. A verified grid can apply automatically without interrupting the waveform. Open **Grid** to compare timing or preview the original. **Library → Filters → Needs grid review** lists outstanding differences.

**Shift + Browse** makes a paused copy from the opposite channel to your assigned deck. With the default assignments, decks 1 and 2 face each other, as do 3 and 4. You can copy a friend's edit without touching their transport. A live, loading, externally fed or unavailable destination stays protected.

**Cue** returns a playing deck to its Cue point: the saved start, or the last memory cue you called. From pause, hold it to preview. Press **Play** while holding Cue to keep going without a second attack. Shift + Cue returns to the beginning of the track and Shift + Play to the Cue point. Either keeps a playing deck playing and a paused deck paused. The mix point arrows visit the Cue point and the drop. Shift + the left or right mix point arrow saves the current position as the start or drop. Shift + Link toggles **Double countdown**. With more than two decks visible, choose the deck pair at the bottom of the window. Link on its own is unassigned. Shift + the cue/loop arrows steps through hot cues only. Nothing starts from a countdown.

**Shift + Sync** makes the selected deck the tempo master. Press it again on the same deck and it stays master. One Master light indicates which deck sets the tempo. If that deck stops while another is playing through an open channel, the app passes the role to a playing deck.

**Sync** follows the master. It blinks while a deck you moved by hand is off the beat. One press drops it back. A different sync target chosen on screen applies only to that follower. **Tempo Reset** lights up and holds the deck at its original tempo, off Sync. Press again to turn it off, then move the tempo fader past zero to use it. Pressing Sync or loading a track turns it off too. Shift + Tempo Reset cycles through ±6%, ±10%, ±16% and ±100%. The onscreen menu also offers ±12%. **Key Sync** uses the closest relative major/minor pair from the two stored keys. Hold it to reset the shift. Shift + Key Sync toggles Key Lock. Turning Key Lock off clears a persistent shift. The sampler, effects and key processing are original Selecta instruments.

Press **4 Beat** for a one-bar loop or to exit. Shift + 4 Beat toggles four bars. Use In and Out for manual edges, with Shift to halve or double. The jump arrows move four beats, or 16 beats with Shift. The long-press message repeats four beats until release, a layer change, the track boundary or a ten-second cutoff. The wheel bends tempo at the rim. Touch the top to scrub. Shift turns scan. Shift + Slip toggles bend-only operation. Slip keeps an underlying position for a return. Hold Reverse to go backward.

## Eight pads and two pages

Use the two page arrows to select page 1 or 2. The app follows the bank and page in each pad message, even if the window has yet to redraw. The on-screen pad labels show the current actions. Holding Shift highlights the affected bank and previews the alternate actions. A physical pad always follows the message sent by the device, even if the window lags. Shift + page left or right selects elapsed or remaining time for that deck.

| Mode | What a pad does |
| --- | --- |
| Beat Jump | Page 1 reads −1, +1, −4, +4 across the top and −16, +16, −64, +64 underneath. Page 2 starts at ±2, ±8, ±32 and ±128. Edit each page with the sliders icon beside the pads. Shift reverses the chosen jump. |
| Hot Cue | An empty pad saves the current position. A filled pad starts playback at its cue. Shift recalls without starting a paused deck. There are sixteen slots per exact edit. |
| Shift + Beat Jump | Loop lengths double from 1 to 128 beats on page 1 and from 1/16 to 8 beats on page 2. Press again or use Shift to exit. |
| Pad FX and Shift + Pad FX | Hold for one of 16 effects. Page 2 runs the rhythmic pattern four times faster. |
| Shift + Hot Cue | Hold a key to preview from cue while paused, or temporarily shift the playing track. |
| Shift + Sampler | Set a persistent key shift. Shift + pad returns to the original key. |
| Sampler | Trigger one of 16 sounds, including [your own cuts](Library-and-pads.md#cut-a-sample). Shift + pad stops that sound. The level and cue controls serve the shared kit. |

## Move a part or link two layers

Use the icons in a deck’s title bar to switch Drums, Vocal, Inst and Bass on or off. Bass needs Studio. Open the arrow beside them for Part EQ, moves between decks and Dual control. **Instant** estimates attacks, centered vocals and the rest of the mix. Some instruments can leak into Vocal. For offline preparation, **Studio** uses the bundled model. The source file stays unchanged. [Preparing parts](Library-and-pads.md#prepare-parts) explains what the progress strips mean.

| Gesture | What happens |
| --- | --- |
| Tap Drums, Vocal or Inst | Mute or restore that part. Play continues even with all three off. |
| Shift + double-tap a part | Move that enabled part to the other layer on this side, 1 ↔ 3 or 2 ↔ 4. The destination takes the source's edit, timing and play state. Its fader, EQ, crossfader assignment and Color stay in place. |
| Shift + channel Cue | Change High, Mid and Low into Vocal, Inst and Drums level controls. The same physical knobs now set those levels. Press again for normal EQ. |
| Shift + Deck Select | Link both loaded layers on one side for Play, pause, Cue, jog movement, jumps, reverse, slip and loops. Press again to unlink. Mixer controls stay independent. |
| Tap an FX part selector | Include or exclude that part from deck effects. Hold Shift and tap to target just that part. Use **Beat FX > Deck FX** for the same choices on screen. |

**Try it with deck 2 playing.** Prepare deck 4 with its fader closed. Hold Shift and double-tap Drums on 2. Its drums leave deck 2. Cue 4 in headphones, then bring it up. With both strips at matched levels, centered effects and neutral EQ the two layers recombine. Link the layers, use the +4 pad and check that both playheads move together.

A move replaces the receiving track. Pause the destination, release the source wheel, free any followers of the destination and check ownership first. A delayed action for a changed selection is rejected. A new load or handoff can release the link. The controller cannot take a live deck from a friend. Use the ordinary handoff controls.

## Mix and monitor

The fifth knob is **Color**. Select Space, Dub Echo, Crush, Pitch, Noise or Filter. Press the selected effect again to bypass it. The center is dry. **Beat FX** has a separate selector, destination, length, depth and On button. It covers all 14 selector positions using original audio processing. Send to a deck, master or sampler. **Mic** appears as a destination only after a mic is assigned with **Open ASIO with inputs**. Without one, the hardware Mic position turns the send off and shows a warning. The app reads the selectors only when they move. Turn each selector once after connecting so the screen matches the panel. These selector messages follow E1 and have not been checked on a physical controller. The part selectors apply to deck processing. A master effect processes the combined signal.

**Fader start is off by default.** Enable it under **File → Controller settings → Fader start and jog sensitivity** to accept the controller's dedicated Shift + channel-fader start, sync and cue messages. A normal fader movement only changes level. If the device does not transmit a dedicated message, there is no automatic start.

To replace a worn fader, click **MIDI**. You can do this with music playing. Connect a second controller and rescan with the round arrow. Under **Listen to** select the spare. Click the affected channel fader on the mixer and move its replacement. Check the new input and click **Replace binding**, then **Done**. Both bytes from the original fader and its dedicated start messages are ignored. Remove the binding to restore the native input. Bindings, preferences and ports live in **Data/midi.json**, **Data/controller.json** and **Data/controller-ports.json**. Headphones and booth stay local.

## Coverage against the manufacturer's table

The audit reads the [AlphaTheta DDJ-FLX10 MIDI Message List E1](https://downloads.support.alphatheta.com/software_info/dj-controllers/DDJ-FLX10/DDJ-FLX10_MIDI_Message_List_E1.pdf) separately from the compiled profile. It observed **1,607 of 1,611 input addresses** and **1,423 of 1,423 feedback addresses** with none outside the table. The four unassigned inputs are the unshifted Mix Point Link buttons. One address is a MIDI status and control number. A paired fader uses two. Pad modes, pages, Shift and the four layers account for 1,024 in each direction. These counts measure message coverage. They cannot establish hardware behavior, latency or sound quality.

| E1 figures | Selecta handling |
| --- | --- |
| B1 to B3 | Browse, load, copy, switch focus and select panes |
| D1 to D8 | Cue, Play, wheel, pitch, layers, dual control, sync, reset and key |
| D9 to D11 | Active parts and their dedicated Shift + double-tap messages |
| D12 to D25 | Cues, loops, mix points, reverse, quantize, slip, jumps and held repeats |
| M1 to M13 | Crossfader, assignments, faders, optional fader start, trim, EQ, cue, master, headphones and booth |
| M14 to M18 | Mic EQ and switch, line/phono state and source selection |
| M19 to M22 | Sampler cue and level, four channel meters |
| F1 to F16 | Color, deck part sends, Beat FX selection, destination, length, depth and activation |
| P1 to P14 | Eight banks, two pages, alternate pads, mode and page lights |
| Jog and lamp feedback | Play, cue, parts, effects, pad colors, rings, angle, time, tempo, speed, cue point, sync, key and shift |

The profile follows the hexadecimal status column, expands M11 across four decks and restricts M16 to channels 3 and 4. Some F13 and F14 selector annotations exceed a seven-bit MIDI byte. The app uses the documented note number with a legal nonzero value for selection and ignores zero releases.

**Master meter.** The four channel meters accept MIDI. The physical master meter has no MIDI control (Pioneer E1, M21). When sound goes to another Windows device, read the master level in Selecta.

**Jog screens (Windows beta).** In **Controllers**, **Lights & jog screens** and **Waveforms & cover art** are on from the start. Load a local track with an embedded cover. Switch the jog display between waveform and artwork views. The controller uses its own USB display interface. Leave the audio routing alone. If the display is wrong, turn off the beta option to keep ordinary lights and MIDI feedback.

With **Layout → Decks → Deck number and color on FLX10 artwork**, a badge on the cover shows the software deck and its color. A track without a cover can still show the badge. The jog ring has separate hardware indicators.

The waveform mixes blue for bass, orange for mids and white for highs. The display leaves vertical space above sustained sound for short peaks and blends nearby colors so the bands are easier to follow. Tracks longer than about 7 minutes 17 seconds skip the waveform because the controller's sample count would overflow. Cover art is a 240 by 240 JPEG. Selecta reduces quality as needed to fit the transfer. Reloading the track sends the cover again.

**Key notation on the jogs.** The screens follow **Key notation** in Settings. Selecta sends the choice in three places, because the public sources disagree and none of them has been checked on Selecta's own hardware:

- Note 5B on channel 16. This is the status column (9F) of E1's "Key display format" row. Versions up to 0.7.12 sent only this one, and the FLX10 still showed musical keys.
- Note 5B on channels 1 to 4. This is the MIDI channel column of the same row, and the key itself also uses those channels.
- Bit 7 of the key byte in the USB display packet, used with **Waveforms & cover art** on. A [DDJ-1000 project](https://github.com/ntamas94/pioneered-by-ntamas/blob/main/ddj1000-linux/bridge/djbox-ddj-bridge.py) found by testing that this bit selects Camelot. The FLX10 mapping below shows Camelot with it set. Nobody has published an FLX10 test with it clear.

The two notes are repeated about every two seconds, with the key, in case the screens miss them while starting. E1 also prints a Camelot row that numbers C major 1B instead of 8B. The FLX10 mapping measured the usual numbers over USB. [Swiftbox](https://github.com/matteoscaringi/Swiftbox) keeps the screens on musical keys because it says their Camelot labels do not follow the usual wheel. If step 3 shows 9A, do not mix by the jog's key label. Choose Musical until Selecta corrects the numbers.

To find out which one your controller follows, open **Check controls** and press **Jog key**. Deck 1's screen gets the same key five times, a step per press. Note which steps show 4A, which show Fm and anything else.

| Step | Note on channel 16 | Note on channels 1 to 4 | Bit 7 over USB |
| --- | --- | --- | --- |
| 1, as in 0.7.12 | Camelot | Musical | Camelot |
| 2 | Musical | Camelot | Camelot |
| 3, in use now | Camelot | Camelot | Camelot |
| 4 | Musical | Musical | Camelot |
| 5 | Camelot | Camelot | Musical |

To check the [community display mapping](https://github.com/Veezuhz/Mixxx_FLX10_Controller_Mapping/blob/main/PioneerDDJFLX10-screen.js) on hardware, choose Camelot in Selecta and load a local 4A track with visible cover art. Look for 4A on the jog, then 11A after shifting up a semitone. Compare a quiet passage with the drop and switch to artwork view. Packet tests cover these values. The physical display still needs verification. The option does not install a driver or change the controller's saved backgrounds.

**Sound Color FX.** New mixes start with no effect selected. Press a button to select an effect. Press it again to turn it off. When all six lamps are dark, the Color knobs have no effect.
