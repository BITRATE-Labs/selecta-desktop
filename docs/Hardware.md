# Equipment checks

The Windows checks use a paused stereo WASAPI opening, an isolated software ASIO test and generated FLX10 messages. The measurements in the software report stop at the app. No live audio settings or existing controller profiles were changed.

| Check | Status | How to measure on the actual setup |
| --- | --- | --- |
| Separate stereo pairs | Unverified | Start low. Patch master and phones separately. Check deck 1 solo, then deck 2 in cue with its fader closed. Capture both outputs. Disconnect each device in turn and confirm the master never acquires the isolated signal. Reopen explicitly. |
| Warm Play to headphones | Unverified | Use a common clock for an electrical button/contact reference and an independently recorded headphone signal. After warming both loaded tracks, collect 100 Play presses with deck 2 cued and its fader closed. Count 20 ms or faster, list any missed attacks and report the slowest result. Target at least 95 of 100. |
| FLX10 ports and layers | Unverified | Open the regular build on a fresh copy. Check one named device, the correct computer input, a clean disconnect while Cue is held and reconnect. Try all four layers. Check lights, screen mode, BPM, key, time and meter feedback. Verify that no release fires another start. |
| FLX10 pad test | Unverified | Choose File → Controller settings → Check controls → Beat Jump. Tap each pad once, repeat the other page, Shift and each layer. Confirm the printed jump sizes, releases and lamp colors. Check a pad held through a layer change and reconnect. Keep the local log with the equipment record. |
| Layers, parts and fader start | Unverified | Hold Shift and double-tap Drums on deck 2 to move it to 4. Listen to each strip and then both. Open the arrow beside the drum, mic and note icons for Part EQ and Dual control. Shift + channel Cue switches Part EQ. Check shifted FX selection. Try two linked jogs and a jump. Try a blocked live copy. Check that ordinary moves never start playback. Enable Shift + fader start explicitly and confirm one attack. Check the old fader again after replacement. |
| Windows ASIO | Unverified | Open the driver at low volume. Note channel names and pair assignments. Check master, closed-fader cue and booth separately. Verify that disconnection stops the selected route, then restart. Last outputs should return when you choose the driver and mic and line must be off. |
| Live inputs | Unverified | Use only isolated feeds. Try a line channel, mic EQ, talkover, booth and mic FX. Verify the mic mutes after MIDI loss, with no feedback or doubled signal. Record a short WAV. Clear inputs before trying replay and a shared set. |
| Audience mic | Unverified | Try it in Solo and in a room of two computers, and listen on the second for the voice, Talkover and the music's return. With a deck playing, choose a Windows microphone and confirm the music never gaps. Go on and off air twenty times and listen for clicks, then talk for five minutes. Unplug the mic while on air and check that the music keeps playing at full level. Check whether Windows lowers the music while the mic is open. Reconnect the controller with its mic switch up and confirm the mic stays off. |
| Voice chat | Unverified | Two people on different networks join voice in a room. Check both hear each other, and the message when a network blocks it. Hold F8 with another window in front, then a side mouse button. Keep holding while another device is plugged in and check you are not cut off. Move the main output to the voice headphones and check friends go silent. Unplug the headphones and the mic in turn and check nothing moves to the speakers. Try one Bluetooth headset. Check whether Windows lowers the music while the mic is open. |
| FLX10 jog and Beat FX | Unverified | Measure one wheel turn in MIDI with the set stopped. Check that a full turn at normal speed covers 1.8 seconds. Compare top, side, release, slip and reverse. Listen to all 14 Beat FX on each supported destination. Verify a mic selection stops a stale send when no input is assigned. |
| Controller feel | Unverified | Learn two inputs. Move a fader slowly and quickly through its range. Move the old fader after replacing it with a second device. Check response, touch, unintended jumps, neighboring controls and persistence after reconnect and restart. |
| Eight pads and Color | Unverified | Use native pads or learn pads in reading order. Press each once, then play a fast pattern. Check exact jumps of 1, 4, 16 and 64 beats in both directions. Switch banks, repeat and note any double triggers. Test each Color knob and effect button. Verify the center detent, travel, cue isolation, selected effect and toggle to bypass. |
| Two computers | Unverified | Use different local music. Save both masters with different start times and pass the live clock to the other computer, then back. Compare the common room frames. Check timing, sustained drift, missing files, handoff and recovery across a cable interruption. Separately capture the listener path if that experience matters. |

The contact-to-headphones result is unknown, including the worst press. A synthetic UI action and software buffer cannot supply that measurement.
| Windows display | Unverified on multiple monitors | Move a window between displays with different Windows scale factors. Enlarge system text, refocus and compare **View → Text size** with the Windows setting. Check play controls, scrolling, the incoming beat and playlist names. |
| SteamVR | Unverified | Check the locked panel over a running scene. Move the head and hands, try a different distance and recenter. Confirm the panel stays put, ignores hand input, remains legible and disappears on Hide. Check frame time, tracking loss, runtime shutdown and continued sound. |
| Custom sampler | Unverified on the controller | Load a private cut, check the preview output, then play and stop each page. Verify the lamp, pad order, headphone isolation and level. |

## Check the eight Beat Jump pads

With the controller connected, go to **File → Controller settings → Check controls → Beat Jump**. Choose Beat Jump on the controller, then click **Reset taps**. Tap and release each pad once. Use both pages on each deck, with and without Shift. Choose **Save local log** as soon as you finish. Keep that log in **Data/Checks**. Use a separate log for rapid hits and interruptions.

Open PowerShell in the **Scripts** folder. Replace the path with your saved file. The second command limits the report to the eight unshifted pads on deck 2, page 1.

~~~powershell
./check-jumps.ps1 -Log '<Selecta folder>/Data/Checks/FLX10-1234.json'
./check-jumps.ps1 -Log '<Selecta folder>/Data/Checks/FLX10-1234.json' -Deck 2 -Page 1 -Layer Normal
~~~

**Clean** counts slots with one press and one release. **Check** lists the pads to try again, numbered from left to right across the top row and then the bottom row. The report matches the incoming MIDI bytes against the selected deck, pad, mode and page. It also checks for interrupted, unmatched, repeated or still-held presses. **Beats** shows your saved jump layout. Use **-Json** to save structured output. An incomplete log after Reset taps needs a new sweep. The saved messages cannot tell you how a pad feels or whether its lamp lit.

## Measure 100 Play presses from one WAV

Use the optional Windows x64 tool **selecta-measure.exe** if you have an independent multichannel recorder and a synchronized physical trigger reference. It reads a local WAV offline. It never opens an audio device. A screen capture, MIDI event time or mouse click cannot substitute for the physical reference.

1. Build the tool with `cargo build --release -p selecta-engine --bin selecta-measure` and run it from **target/release** with `--tone './Cue test.wav'`. Import that file. Load **Cue test.wav** on deck 2. Use the start of the file as its cue, original speed, neutral controls and no effects, sync or Quantize. Close its fader. Turn on its private cue. Stop the other decks and listen at a low level. The test file starts with a short frequency sweep and has a silent tail.
2. Record all channels on one clock. Channel 1 must contain a distinct reference pulse per physical Play contact. Channel 2 is one side of the headphone return. Optionally record one or both sides of an otherwise silent master on channels 3 and 4. Two channels can measure timing alone. Use an interleaved WAV at 44.1 to 192 kHz with 16, 24 or 32-bit PCM or 32-bit float. Keep the capture free of other audio.
3. Warm up before recording. Leave quiet space at each end. Press Play once, wait for the sweep, then press Cue during the silent tail to return to the beginning. Give each press at least a second and repeat for exactly 100 recorded Play contacts. Only Play should generate a reference pulse. The tool requires 30 ms below the contact threshold to separate pulses and a full 250 ms observation after each contact.
4. In PowerShell, choose a fresh CSV name. The WAV stays untouched.

~~~powershell
./selecta-measure.exe './recording.wav' './my-presses.csv'
<repository>/Scripts/measure-press.ps1 -Log './my-presses.csv'
~~~

The meter measures from the first absolute reference crossing to the first headphone crossing and checks the expected sweep shape. The default thresholds are 0.25 and 0.002 of full scale. If needed, set both from a separate calibration recording and document them before testing. For example, `./selecta-measure.exe './recording.wav' './run-2.csv' 0.20 0.003`. Each row records the thresholds, frame numbers and any issue. Rates, filtering and noise can affect threshold timing.

A clean result requires 95 or more responses within 20 ms and no missing or flagged events. The meter lists the worst recognized press. It flags missing or unexpected attacks, extra sound, clipping of the cue return and activity on a recorded master above the sound threshold. An unmatched sweep counts as a miss. Exit code 2 means review the CSV. Code 1 means the input or output path prevented a valid result. Keep the raw WAV. Review flagged events by ear and inspect the waveforms. A low reading cannot rule out quieter leakage or two nearly coincident attacks. Still check real music, the physical first kick and both outputs.

## Manual log template

Record device names, physical wiring, sample rate, controller, buffer mode, network, test date and which machine is the reference. For a recording at sample rate R, elapsed milliseconds equal 1000 times the difference between the first audio frame and trigger frame divided by R. Mark a missed kick as a failure, never as zero latency. The included blank CSV provides one row per trial.

Copy **Tests/blank-press-log.csv** to **my-presses.csv** and fill in the trigger frame, first headphone frame, sample rate and **yes** or **no** in the missed_kick column for each press. Leave the first headphone frame empty on a miss. Run the following in PowerShell from the repository.

~~~powershell
./Scripts/measure-press.ps1 -Log ./my-presses.csv
~~~

The script reads the frame counts and leaves the CSV untouched. It ignores hand-entered elapsed times. A pass requires at least 95 presses at or below 20 ms and no missing kicks. The worst observed delay applies only to captured attacks. A missing kick is listed separately. An incomplete log cannot establish a timing result.

## DDJ-FLX10 headphone check

Open Audio while offline. Turn down the physical master and headphones first. Leave the stream and recording off.

1. If Windows offers four playback channels, choose that device as master and select channels 3 + 4 for headphones. A stereo endpoint alone cannot send an independent headphone mix.
2. For ASIO, choose the DDJ-FLX10 driver under **Audio driver**. It opens with outputs 1 + 2 for master and 3 + 4 for cue, unless you saved other pairs. These assignments need a listening check. Leave mic and line inputs off.
3. A new driver runs a silent startup check in another process first. If it fails, keep using the existing outputs. The check cannot verify the physical sockets or protect against a later driver crash.
4. Play deck 1 on master. Close deck 2's channel fader, play it and press its headphone Cue button. Turn headphone Mix toward Cue, turn Master Cue off and slowly raise headphone Level. Only deck 2 should be in the headphones. The main speakers should still play only deck 1.
5. Turn deck 2 Cue off, then enable Master Cue and turn Mix toward Master. Check the light and listen for deck 1. If either route is wrong, lower levels and disconnect the outputs before changing pairs.

The automated four-channel test uses 44,100 Hz and 256 frames, with a separate signal on a closed channel. Physical headphone routing is unverified.
