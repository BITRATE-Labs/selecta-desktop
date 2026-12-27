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

During a replay drag, the slider, clock and line move together. Selecta rebuilds the mix once when you release. Rebuilding can take longer for a section with echo or Key Lock. The saved timeline and recording stay unchanged.

Opening a large collection unpacks it in the background. When you sort a large list, you can keep browsing the current order while the app prepares the new one. A library search need not redraw a strip of music.

A late frame cannot move an audio cue. The display estimates the playhead only briefly between updates. It stops guessing when updates go stale and resets on a seek or loop. A long stall can still freeze controls or the picture. Losing the audio device, exhausting memory or missing an audio deadline can interrupt sound.

## How do I know this PC is in trouble?

The **Load** meter in the bottom bar shows how much of the time for each piece of audio the mix takes. At the end of the meter the sound cuts out. The thin mark is the worst of the last ten seconds. It stays grey below 70%, then turns amber, and red from 100%.

While something is wrong, one line grows out of the meter: above it, or to its left without the library. An amber line can be hidden until it happens again. In a very narrow window the line shortens, down to its warning sign.

Click the meter or the line for **Performance**. It shows what is wrong and what to do, load over five minutes, room delay and buffer, and the processor and memory for Selecta and the whole PC. Late frames, power and recording space (under two hours) appear only when they matter. **Diagnostics…** there has the report to save. To hide the meter, turn off **Load meter in the bottom bar** under **Layout → Decks**. Warnings still appear.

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
| Window is slow                      | At least 20 late frames in each of two ten-second spells. The sound is on time                                                                      |

Processor and memory are only background. A busy PC can sound perfect and an idle one can drop out. **Load** is the share of each audio block’s time that mixing takes: at 100% the sound is late. Task Manager shows something else. There is no graphics reading, because Windows has none that is both cheap and reliable for one app. The log keeps the processor, memory and power readings from the moment of each warning, and one summary line per five minutes of play.

## Send the master to OBS on this PC

1. In **Audio → OBS**, choose **Start output** and **Copy OBS address**.
2. Add a **Media Source** in OBS. Clear **Local File**. Paste the address in **Input** and type `wav` in **Input Format**.
3. For faster startup, choose **Copy FFmpeg options** in Selecta. Paste into **FFmpeg Options** in OBS. The value is `probesize=64 analyzeduration=10000`.
4. Check the OBS meter before the first track. Mute duplicate desktop capture. With the channel closed, headphone cue alone should leave this meter still.

The link carries the final 48 kHz stereo mix as floating-point WAV to a single local reader. Master audio follows you between Solo and rooms. Opening a recording stops the feed. Choose **Start output** to resume it when you return to mixing. A slow reader can lose packets without holding up the mixer. The panel reports the total missed time. Keep the address private.

## What the meters measure

Use **Speakers** in the footer to turn down or mute this computer without changing the mix. It follows sample rate conversion on the Windows playback pair. Changes ramp over 5 ms. This setting does not affect booth, headphones, the master meter, saved audio, the OBS feed or a friend’s output. The slider remembers its last setting on this computer.

Each deck meter shows its signal after trim and EQ, before the channel fader and crossfader. A moving deck meter with the fader down is normal. The recording timeline measures the channel after both faders. The final meter shows the processed stereo master. The amber reduction indicator shows when processing turns the signal down.

The filled bar follows average energy (RMS). The short line holds a peak for 145 ms. A deck meter runs from −45 to +3 dBFS in equal steps, so full scale sits 15/16 of the way up. The bar's colours are set for average level: a loud master at unity sits in the yellow, about 3 dB of trim takes it into orange and full trim into red. The peak line has its own colours: orange from −1 dBFS and red above full scale inside the floating-point mixer. The master meter holds its peak line the same way, red at 0 dBFS. Check the master separately for output clipping.

The spectrum combines energy from both channels into bands spaced by a third of an octave. Compare the bass, middle and treble against the same source at the same level. Use the separate RMS and peak readings for overall signal level. These are digital levels, not a measurement of the sound pressure in the room.

**Upward compression** measures the stereo signal before the master fader. **Below** sets an RMS threshold from −54 to 0 dBFS. A 2:1 ratio lifts a passage 6 dB below that threshold by 3 dB once it settles. **Max boost** caps this lift. The boost meter shows only the changing part. A 1:1 ratio leaves that part at zero.

**Attack** sets how quickly lift builds as the music gets quieter. **Release** sets how quickly it backs off as the level returns. The detector smooths the signal over 28 ms. New profiles use a 300 ms attack, 4 ms release, -36 dBFS threshold, 1.5:1 ratio and 2 dB maximum boost. **Makeup** adds or subtracts up to 12 dB across this stage before the regular compressor, including during loud passages. Negative values help compare the two settings at a similar loudness. Bypassing upward compression also bypasses its makeup.

With three-band dynamics a bass hit can trigger compression in the lows independently of the highs. The final stereo limiter still catches the combined peaks when enabled. Bypassing it requires confirmation. Peaks above full scale can survive in the floating-point master WAV and clip at the audio device. Turn the limiter back on before raising the output.

New profiles start with a 2:1 compressor at −12 dBFS, 8 ms attack, 160 ms release and 2.5 dB of makeup gain. A −1.5 dBFS ceiling leaves room above the mix. Headroom takes 5 dB off the summed mix first, ahead of the master chain and the booth feed; channel outputs and deck meters are unaffected. Soft clip is on: the limiter aims 1.5 dB under the ceiling with a 2 ms attack, and a tanh soft clipper between that knee and the ceiling catches what gets through. Rendered samples still never exceed the ceiling. The aim is to control overlapping tracks while leaving quieter sections quieter.

Auto gain is on in new profiles. Whenever the limiter takes off more than 0.3 dB, a slow rider lowers the summed mix at the Headroom point, master and booth alike, by about 1 dB per 0.75 s for each dB of excess, to at most 12 dB. Otherwise it gives the level back at 0.5 dB per second, up to unity, but only while the mix is loud enough to test it: while the limiter input's slowly falling peak (10 dB per second), with the rider's cut removed, is within 10 dB of the limiter threshold. Quieter, as in a breakdown, it holds its level, so the stack comes back without slamming the limiter; after 20 seconds of quiet it gives the level back anyway. With four loud tracks stacked it settles near 4 dB within 6 seconds and keeps the limiter under about 0.5 dB on average, rippling by under 0.4 dB within any second; a track left alone afterwards is back within 0.5 dB about 7 seconds later. It updates per sample, so the output does not depend on the audio block size. Turning Auto gain or the limiter off returns it to unity at once.

Auto gain can also lift master and booth at 0.5 dB per second. The lift limit defaults to 6 dB and ranges from 0 to 12 dB. It measures stereo RMS before headroom and master level in 100 ms windows. After three seconds above the -40 dBFS noise floor, it uses smoothed energy to lift toward -18 dBFS. Loud passages do not restart the measurement or block lift on a timer. The 20-second hold applies only to releasing an existing cut. With both processors enabled, each upward compressor can use the lift limit remaining after slow gain. Manual makeup stays separate. Excess lift normally falls at 4 dB per second. When a window reaches about -12 dBFS RMS or the limiter input reaches 90% of threshold amplitude, lift falls at 240 dB per second (about 50 ms for 12 dB). A returning hit can still carry existing gain while it falls. The peak limiter stays active on master.

The limiter follows both stereo channels together. A large sample in either channel reduces both. This preserves the stereo image. The ceiling applies at the 48 kHz mix point. Later conversion, encoding or playback can produce higher peaks. The software makes no guarantee about an analog output or a platform’s loudness target.

The headphones have a separate EQ and limiter. Headphone settings and cue audio stay on that machine. The private monitor filter state is also omitted from replay checkpoints.

## Before a performance

1. Choose the actual main and headphone pairs in **Audio**. With one stereo pair, separate cue is unavailable.
2. Load the longest tracks you expect to use. Rehearse a jump, loop, channel change and cue while your usual VR and streaming tools are running.
3. Listen for the first kick and check that a closed channel stays out of a short master recording. Repeat after changing the sample rate, driver or output device.
4. If something breaks, save the local diagnostic report and note what you pressed. Software timing checks do not measure sound reaching the headphones.
