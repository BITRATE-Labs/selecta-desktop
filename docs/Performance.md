# Keeping the mix in time

You and a friend can use different sample rates. A song recorded at 44.1 kHz has 44,100 samples per second in each channel. A 48 kHz device needs 48,000. Selecta converts the samples to keep a second of music one second long. You can leave the controller at its usual supported rate. The controller’s MIDI buttons and faders send separate messages.

## What changes when we play together?

- The supplying computer decodes the edit once. Everyone mixes the same stereo audio on a 48 kHz clock. Room transfers preserve the decoded samples. They do not send the music through another lossy encoder. [Room audio](Rooms.md) explains the bandwidth and timing limits.
- A deck move has one position in that shared mix. If a sound card needs a different rate, the app converts the combined output and cue for that device. The two tracks still land together. Two different computers can have different speaker and headphone delays.
- **Record** saves a stereo WAV by default. It captures the local mix before the device conversion. It cannot tell you what made it out of someone else’s speakers. Headphone-only playback stays out of that file.
- If a computer runs out of confirmed audio, its output may briefly wait. Check **B2B → Connection details** for interruptions before playing a set. [Room timing](Rooms.md#how-alignment-works) includes the path to the leader.

## What happens when I raise the tempo?

With **Key lock** off, raising the tempo raises the pitch. Turn it on for each deck you want to hold in key. **Sync** follows the master tempo. The **0%** lock centers a tempo fader. Neither switch enables Key lock. A deliberate key change still applies, and dragging the waveform still sounds like scratching.

Selecta tracks sustained notes together across both channels. For the sound between those notes, it matches overlapping pieces at the original playback rate. Sharp attacks stay on the beat. Listen for changes in texture on very close bass notes or fast transitions, especially at extreme speeds.

## Why might the screen pause while the music continues?

The Windows audio callback runs the Rust mixer. Library reads, network transfers and saving the replay have separate work queues. The moving waveforms use a small stream of positions and a separate drawing worker when the display supports it. New tracks send four bytes per waveform point, one each for the peak, lows, mids and highs. The deck labels update on changes such as a beat or a second rolling over.

During a replay drag, the slider, clock and line move together. When you release, Selecta reads the new position from the recorded WAV. With replay data alone, it rebuilds the mix at that position. Rebuilding can take longer for a section with echo or Key lock. The saved timeline and recording stay unchanged.

**Key lock** uses the normal playback path at the original tempo when the key is unchanged. Changing tempo while holding the key takes extra processing.

**Settings → Decks → Prepare Studio stems** can keep the processor busy even while a track is paused. Turn it off to prepare stems only when you need them. You can still use the instant split.

Opening a large collection unpacks it in the background. When you sort a large list, you can keep browsing the current order while the app prepares the new one. A library search need not redraw a strip of music.

A late frame cannot move an audio cue. The display estimates the playhead only briefly between updates. It stops guessing when updates go stale and resets on a seek or loop. A long stall can still freeze controls or the picture. Losing the audio device, exhausting memory or missing an audio deadline can interrupt sound.

## How do I know this PC is in trouble?

The **Load** meter in the bottom bar shows how much of the time for each piece of audio the mix takes. At the end of the meter the sound cuts out. The thin mark is the worst of the last ten seconds. It stays grey below 70%, then turns amber, and red from 100%.

A warning appears above the meter, or to its left when the library is closed. Click **×** to dismiss the current warning, including a red one. If there are several, the next one takes its place. You can also choose **Dismiss all warnings** in **Performance**. Dismissing a warning leaves monitoring and the readings in Performance running. A new incident or a more serious warning can appear again.

Click the meter or the warning text to open **Performance**. It shows what is wrong and what to do, load over five minutes, room delay and buffer, and the processor and memory for Selecta and the whole PC. Late frames, power and recording space (under two hours) appear only when they matter. **Diagnostics…** there has the report to save. To hide the meter, turn off **Load meter in the bottom bar** under **Layout → Decks**. Warnings still appear.

| Line                                | Appears when                                                                                                                                        |
| ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Sound may be cutting out            | The mix missed its deadline, the audio driver reported an overload or the device stopped asking for sound for 0.2 s, in two of the last ten seconds |
| This PC can’t keep up with the room | The mix is over a second behind for three seconds, or the room had to reconnect this PC because of that                                             |
| Sound close to cutting out          | Mixing took 70% or more of the time available, in three of the last ten seconds                                                                     |
| Recording drive is too slow         | Two seconds of recording wait to be saved                                                                                                           |
| Recording drive is nearly full      | The recording stops by itself within an hour                                                                                                        |
| Room sound is arriving late         | The connection held up the room’s sound twice within three minutes. A cause appears only if one was measured at the time                            |
| Memory is nearly full               | Under 500 MB is free for 30 seconds                                                                                                                 |
| Battery is low                      | 20% or less, unplugged                                                                                                                              |
| Windows is saving power             | Energy saver is on while music plays or in a room                                                                                                   |
| Window is slow                      | At least 20 late frames in each of two ten-second spells, and a cause is known or Stage is open. The sound is on time                               |

Processor and memory are only background. A busy PC can sound perfect and an idle one can drop out. **Load** is the share of each audio block’s time that mixing takes: at 100% the sound is late. Task Manager shows something else. There is no graphics reading, because Windows has none that is both cheap and reliable for one app. The log keeps the processor, memory and power readings from the moment of each warning, and one summary line per five minutes of play.

## Send the master to OBS on this PC

1. In **Audio → OBS**, choose **Start output** and **Copy OBS address**.
2. Add a **Media Source** in OBS. Clear **Local File**. Paste the address in **Input** and type `wav` in **Input Format**.
3. For faster startup, choose **Copy FFmpeg options** in Selecta. Paste into **FFmpeg Options** in OBS. The value is `probesize=64 analyzeduration=10000`.
4. Check the OBS meter before the first track. Mute duplicate desktop capture. With the channel closed, headphone cue alone should leave this meter still.

The link carries the final 48 kHz stereo mix as floating-point WAV to a single local reader. Master audio follows you between Solo and rooms. Opening a recording stops the feed. Choose **Start output** to resume it when you return to mixing. A slow reader can lose packets without holding up the mixer. The panel reports the total missed time. Keep the address private.

## What the meters measure

Use **Speakers** in the footer to turn down or mute this computer without changing the mix. It follows sample rate conversion on the Windows playback pair. Changes ramp over 5 ms. This setting does not affect booth, headphones, the master meter, saved audio, the OBS feed or a friend’s output. The slider remembers its last setting on this computer.

Each deck meter shows its signal after loudness matching, trim and EQ, before the channel fader and crossfader. A moving deck meter with the fader down is normal. The recording timeline measures the channel after both faders. The final meter shows the processed stereo master. The amber reduction indicator shows when processing turns the signal down.

The filled bar follows average energy (RMS). The short line holds a peak for 145 ms. A deck meter runs from −45 to +3 dBFS in equal steps, so full scale sits 15/16 of the way up. The bar's colours are set for average level: a loud master at unity sits in the yellow, about 3 dB of trim takes it into orange and full trim into red. The peak line has its own colours: orange from −1 dBFS and red above full scale inside the floating-point mixer. The master meter holds its peak line the same way, red at 0 dBFS. Check the master separately for output clipping.

The spectrum combines energy from both channels into bands spaced by a third of an octave. Compare the bass, middle and treble against the same source at the same level. Use the separate RMS and peak readings for overall signal level. These are digital levels, not a measurement of the sound pressure in the room.

**Upward compression** measures the stereo signal before the master fader. **Below** sets an RMS threshold from −54 to 0 dBFS. A 2:1 ratio lifts a passage 6 dB below that threshold by 3 dB once it settles. **Max boost** caps this lift. The boost meter shows only the changing part. A 1:1 ratio leaves that part at zero.

**Attack** sets how quickly lift builds as the music gets quieter. **Release** sets how quickly it backs off as the level returns. The detector smooths the signal over 28 ms. New profiles start with upward compression off, because it moves the gain inside a beat: by about 1 dB in a breakdown at its first settings. Those are a 300 ms attack, 4 ms release, −22 dBFS threshold, 1.5:1 ratio and 2 dB maximum boost shared with Auto gain. Raise **Boost limit** first. **Makeup** adds or subtracts up to 12 dB across this stage before the regular compressor, including during loud passages. Negative values help compare the two settings at a similar loudness. Bypassing upward compression also bypasses its makeup.

With three-band dynamics a bass hit can trigger compression in the lows independently of the highs. The final stereo limiter still catches the combined peaks when enabled. Bypassing it requires confirmation. Peaks above full scale can survive in the floating-point master WAV and clip at the audio device. Turn the limiter back on before raising the output.

New profiles start with the compressor off. With a fast attack and release it turns the bass down on each kick and lets it back up before the next one. In three bands that also shifts bass against mids. Its first settings are a 4:1 ratio, a −6 dBFS threshold, a 6 dB soft knee, 1.5 ms attack, 160 ms release and 0 dB makeup. The summed signal loses 4 dB before the master chain and booth feed. That leaves room for one track at the matched loudness. The master limiter sees the bands combined. Channel outputs and deck meters are unaffected by master headroom.

Auto gain reduces the level by up to 12 dB when sustained limiting exceeds 0.3 dB. The rate depends on the excess. **Attack** sets the time to remove roughly 1 dB for 1 dB of excess. **Recovery** sets the return rate. The detector follows a peak that decays at 10 dB per second. When that peak, corrected for Auto gain, falls more than 10 dB below the limiter threshold, **Quiet hold** delays recovery through a breakdown.

New profiles and **Reset master** use a 250 ms attack, 0.5 dB/s recovery and a 5 second quiet hold. The limiter releases over 200 ms, slow enough to hold the level from one kick to the next. **Advanced** lets you adjust these independently. Saved timing values still apply when you reopen a profile.

Auto gain can also anticipate a sustained rise using audio already available ahead of the playhead. It reduces existing boost or reserves up to 2.5 dB for the rise without delaying playback. It falls back to the measured signal when a prediction is unavailable. This adjustment uses the same gain control as the feedback from the limiter.

For quieter tracks, set **Boost limit** above zero. The engine measures stereo RMS before headroom and master level in 100 ms windows. After three seconds above the −40 dBFS noise floor, it follows the average toward −18 dBFS, subject to the chosen limit. Upward compression can use any remaining allowance while both are active. Manual makeup is separate.

Soft clip starts on. The limiter aims 1.5 dB under the sample ceiling with a 2 ms attack. A soft clipper rounds the remaining peaks between the knee and ceiling. Turning off Auto gain or the peak limiter returns the automatic adjustment to unity.

With both the limiter and Soft clip on, a sharp attack near the ceiling can briefly reduce both channels together. A second high sample on the same side can increase the correction. It releases within 12 frames after the attack and adds no playback delay. This reduces the risk of peaks between samples. The ceiling still applies to the rendered samples, and conversion or encoding can produce higher peaks.

The limiter follows both stereo channels together. A large sample in either channel reduces both. This preserves the stereo image. The ceiling applies at the 48 kHz mix point. Later conversion, encoding or playback can produce higher peaks. The software makes no guarantee about an analog output or a platform’s loudness target.

The headphones have a separate EQ and limiter. Headphone settings and cue audio stay on that machine. The private monitor filter state is also omitted from replay checkpoints.

## Before a performance

1. Choose the actual main and headphone pairs in **Audio**. With one stereo pair, separate cue is unavailable.
2. Load the longest tracks you expect to use. Rehearse a jump, loop, channel change and cue while your usual VR and streaming tools are running.
3. Listen for the first kick and check that a closed channel stays out of a short master recording. Repeat after changing the sample rate, driver or output device.
4. If something breaks, save the local diagnostic report and note what you pressed. Software timing checks do not measure sound reaching the headphones.
