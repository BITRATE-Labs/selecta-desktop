# Reading the 0.4 evidence

This is the historical two-person protocol and its original measurements. For the current build, use [0.5 verification](Rooms-Evidence.md) and [room recording](Rooms.md#review-later).

Use [the 0.5 guide](Rooms-Evidence.md) for the current room build. This file describes the earlier matching-files test build.

The evidence for 0.4 is under **outputs/v0.4/Evidence**. Every run uses a private local folder. The Windows UI runs use separate WebView2 directories with no app updater. The tests never require music transfer, a public endpoint or a signed-in session.

**Checks** contains the ZIP cross-check, local formatting, types, lint and audio test logs, the equipment tool results and the final combined report. The two isolated timing tests run separately in release mode. They are skipped by the fast suite. A slower check under load is saved with the quiet run.

The portable ZIP and Practice folder stand alone. Some large read-only files in this evidence folder use Windows hard links to the original trial in **work**. Each endpoint independently generated its master, meters and replay. Copy a file elsewhere before editing it. The local test tree holds the long raw captures. The delivery retains the reference masters, exact hashes and independent verification summaries.

## What the different clocks show

1. **DoubleSolo and DoubleFriend** are the exact 48-bar score. Their decks use scheduled frame addresses. A friend operates deck 2 and supplies the selected master in the shared double. Each directory includes the separate post-render capture, the event history and a master WAV. A raw **.f32** capture is 48,000 rows per second. Each little-endian row is four float32 values, master left, master right, phones left, phones right.
2. **Solo20, Host20 and Friend20** are 870 bars at real-time speed in the Rust performance harness. The shared runs use independent processes and an encrypted WebSocket on loopback. Both programs have their own decoder, mixer and writers. A common start epoch and requests sent ahead of their target beats test the exact score under 9 and 31 ms of injected one-way delay. The harness samples simulated controls at 25 Hz. The 12 cycles switch pairs 11 times and leave deck 1 playing during both cuts of deck 2. The reference WAV and replay are included for each long run. Per-client reports and SHA-256 values identify both recordings. The large raw captures and the second client’s recording remain in the working project.
3. **LiveWindows** uses two instances of the actual Tauri executable, separate render clocks, 13 and 47 ms of outbound delay, and ordinary unscheduled input. Each UI watches the playhead and estimates lead. Both computers record their own masters. A second run chooses the other reference. The reported timing differences are in each recording’s local sample clock. A zero-difference replay confirms reconstruction of what that client mixed. The action and gesture reports line up both clocks at the first Play and measure later differences. The manual test requires the requested beat to be the nearest beat to every applied action. They cannot prove acoustic timing or performance between two physical computers.
4. **BeatWindows** repeats the two-window trial with the optional Quantize button enabled. Every Play still requires a press. The test checks the exact intended beat for each move and rejects a missed grid line.
5. **Desktop20** uses the regular controls of an extracted Windows build. Over 20 minutes each deck has six starts and changes edit five times. Decks 1 and 3 alternate the lead. Decks 2 and 4 enter twice per phrase. **rotation.json** checks the independently reconstructed mix, the first attack of every start and the resulting 36 entries. The shared run has two software recordings, with a friend supplying the reference. **aligned.json** checks for silence before the first Play, aligns both independent files at that event and compares both channels byte for byte for all common samples. Its hash covers exactly 20 minutes. It lists the lead-in and extra samples for each recorder. Recheck with `node Tests/aligned-masters.mjs outputs/v0.4/Evidence/Desktop20/Shared`. This comparison does not trim the files.

**verified.json** is produced by the independent Node checker. It reads the source PCM, compares the float WAV with the downstream capture, separates the two signals by their known stereo ratios and checks a separately derived bass crossover. Every sample, first cue attack, master entry and level block is checked. A deliberately contaminated in-memory mix must be rejected in the fast check. **replayed.json** compares a reconstruction from event history with the separately saved master. **live.json** applies an independent signal check to the actual unscheduled desktop moves, using its measured block levels for cue and its WAV for master.

The **Practice/Selecta** copy next to Evidence already includes the solo and shared desktop recordings. **Practice/sets.json** lists the original hashes, annotations and the two edits in **The last return**. They come from a single measured pair at the favorite. The other notes mark the brief four-deck overlap and deck 2 closing. Practice also contains the short two-client take from **ControllerRoom/friend**. Its three notes point directly to the Drums move, the opening of deck 4 and the linked four-beat jump. The ordinary Windows ZIP only includes the original 48-bar example.

To inspect another long take inside the app, make a new subfolder with a unique name such as **take-1797282000000-practice** in **Selecta/Data/Takes**. Copy the chosen reference’s take.json, moves.jsonl, levels.jsonl, display.jsonl and master.wav into it. Include readers.jsonl when present. The bundled short example already appears in Takes without any copying. To rerun a short independent check from the source tree use the command below with the extracted build and Evidence folders under outputs/v0.4.

~~~powershell
node Tests/signal.mjs outputs/v0.6.2/Selecta/Crate outputs/v0.4/Evidence/DoubleFriend Friend
~~~

## DDJ-FLX10

**Controller** holds the native E1 profile exercise, the restart test, screenshots, effect timeline, outgoing packets, local WAV and the independent reconstruction report. **ControllerWindows** holds two more runs of the short double through the packaged clients with synthetic MIDI input. These checks cover software actions and the bytes ready for output. They leave the physical USB path and acoustic performance unmeasured. See [controller coverage](DDJ-FLX10.md) and the [hardware procedure](Hardware.md).

**Controller/e1-audit.json** compares the decoded input addresses and emitted feedback with AlphaTheta’s E1 table. The report lists missing and unexpected addresses and records the assumptions used for ambiguous entries. An address is a MIDI status byte and a control number. The eight modes, two pages, ordinary and shifted pads, eight pad positions and four deck layers account for 1,024 addresses in each direction.

**Controller/jumps.log** exercises the default jumps directly through the MIDI decoder, saved pad settings, live session and render clock. It starts from a different bank before each individual hit, sends duplicate presses and release messages, then checks both directions on both pages with and without Shift on every deck. A further 32 hits alternate decks without waiting between messages. All playheads must reach the predicted beats with one change per press and no starts. This isolated test measures no physical latency.

**Controller/software-press-initial.json** and **software-press.json** store two series of 100 warm presses per deck in the release test harness. The input starts at a synthetic queue handoff. Each press includes a duplicate Note On and a Note Off with a nonzero release velocity. A different stereo attack identifies each deck. The test requires one start, the expected first headphone sample and a silent master. The time ends at the rendered private block. USB, WinMM, driver buffering and physical playback are outside this measurement. The verifier checks every sample, count, percentile and worst time independently. Reproduce with **Scripts/verify-controller.ps1 -Paced**.

**ControllerPlus** includes the press and release count for every Beat Jump pad, raw diagnostic messages, output pair restoration, simulated mic, cue and booth levels, part transfers, part FX, guarded loads, dual transport and restart. **ControllerRoom** uses two isolated Windows processes with the FLX10 decoder and a private loopback connection. Its verifier checks the mixed stereo samples during the closed-fader passage, after the two component faders open and during reconnection. It reports the short gap between the two independent fader moves separately. Replay compares the full WAV, including that gap.

**Parts** includes a listening reel, independent sum check and timing reports. The original track is instrumental. A centered lead can appear on the estimated Vocal lane. The processing test renders as fast as possible and includes OS scheduling stalls. The paced test uses the Windows multimedia scheduler, a virtual callback and a 48 kHz software clock. Neither one measures a physical driver, a switch or headphone latency.

**Checks/pad-log.json** tests the optional read-only PowerShell pad-log reader with a real software capture and damaged copies. **Checks/meter.json** tests the separate recording analyzer with known synthetic contact times at three capture rates. It checks the 95/100 and 94/100 boundaries, a truncated session, a clipped response, missing and extra sound, a lone noise spike, overlapping attacks and a simulated master leak. A Rust test imports the tone through the normal WAV decoder and renders deck 2 with a closed fader. It checks the headphone attack at 0, 240, 959, 960 and 961 frames with silence on master and booth. The supplied exercise signals do not provide a physical result. See [the equipment instructions](Hardware.md) for the measurement procedure.

## Screen and control tests

**Screen** contains the live test and restart recordings, the original capture time of each frame, a counter reading at take start, source-file hashes and the local replay-only takes. **comparison.json** checks the fader of deck 2 and the bass of deck 1 against the client pixels while the UI stalls for 820 ms and the replay writer stalls for 950 ms. The 12 fps video is an index of captured images. Use the performance-counter timestamps to measure time, since individual frames can take longer than the nominal interval. **timeline-match.json** checks the desktop CSV export against the double’s independently verified meter rows and exact control events. **paused-wasapi.json** is a silent output opening with all decks paused.

**Controls** contains isolated click measurements and functional checks. Each trial times 100 synthetic Play presses after five warm-ups, from a pre-click IPC arm through the first nonzero virtual cue block. This includes the arm return to the UI. It uses no hardware path. Keep the results separate from the physical checklist in Equipment. The separate virtual pointer estimate starts at the click and includes the first nonzero 5 ms block.

**Design** includes captures of the default view, all three channel-label options, the slider alternative, the pad banks, column selection and an XML refresh. The XML and example music are generated locally for the tests. **Four** holds the solo four-channel capture and separate host and friend handoff recordings. **Color** includes two listening comparisons. **Color.wav** plays the dry drop and both directions of each Color knob. **BeatFX.wav** plays the same dry drop followed by each of the 14 selector positions at half a beat and 75% depth. See **Listening.md** and **BeatFX.md** for times. **verified.json** checks distinct signals, headroom, the individual files and sample accuracy for dry, Echo and Trans against the original WAV. The other recordings exercise seeking inside an effect. When reconstruction needs source positions from just before recording began, readers.jsonl stores those positions and parameters without sound samples.

## Reading and reusing a set

**Ordinary** records normal ZIP launches on fresh copies. The Windows accessibility test opens the bundled example and both 20-minute desktop takes. For each one it jumps to the last deck 2 entry, marks it, closes the program, opens the same take in another process and checks the position again. It compares the exact saved frame and CSV, starts a separate offline retry paused at each saved cue, and rechecks the original files by SHA-256. The accessibility slider may round a large frame number by a few samples. **Example-repeat.json** and **Shared-repeat.json** are separate extractions that recovered the same positions and kept the same four retry cues.

**Ordinary/Practice.json** checks four listed takes, the native playlist order, the shared performance notes and all three controller note jumps. It reads the matching frame back from the offline position control and verifies the live transports are disabled. The test uses a new copy, launches it twice, reads back the exact CSV and checks the paused retry. The annotations and playlist are generated examples. The performance files remain unchanged.

**LocalTool/large-playlist.json** uses 4,096 generated edit records with 2,048 different titles. The first search test expected just the two exact titles for Reflection 2047. Seven other edit IDs contained the digits. The revised test checks all nine returned candidates against the fixture, the two exact titles and the single match by full ID. Two separate processes submit different orders against the same previewed list. One wins. The second must fail again on retry, leaving the first order and all other data intact. No full-size music library or personal profile was used.

**LocalTool** includes a query of the demo with only the replay and metadata present. It shows bar 33 and bar 45 on both edits. **checks.json** includes the bass trade, the note list, and the two different fader values during a delayed display. **shared-query.json** covers the full four-deck performance. **shared-positions.json** compares its answers to the independent master test's starts and on-air measurements. A four-channel passage contributes six pairs. The length of an overlap cannot tell us whether the DJ liked it. See **set-map.png** and **overlaps.csv** for a visual overview and one row per continuous pair in this performance.

**Repeat** records another full-speed pass through the 48-bar score. Every scored run uses the same rehearsal executable. The SHA-256 in each directory identifies it. At frame zero each client logged the same four setup actions in the same order as the original. The comparison permits loading to finish in either order and requires the same prepared state and all subsequent events. The separate captures, masters, meters, displays and entry CSVs matched byte for byte.

## Failure traces and reruns

- **Pair** is the repeatable connection fault test. A friend starts deck 1 and tries a different edit under the same title for deck 2. Both clients see the mismatch. A replacement supersedes a slow selection. A seek and Play while loading, and a later seek outside the file, must leave deck 2 paused. A fresh press is retried with the same ticket. The link is cut and restored, then the DJs hand off deck 1. The test checks sample continuity, starts and exact edits.
- **WindowsPair** is the same type of exercise on two packaged desktops. Local QA invitations and browser profiles stay out of the evidence.
The following historical traces are under **outputs/v0.3/Evidence**.

- **Faults/controller** preserves the failed controller assertions from development. The first test looked for a hot cue in the wrong part of the collection. It ended before creating a take. The second test caught a timing control remaining visible after restart. Turning Quantize off now returns to the previous layout. Both tests passed on the ZIP. Neither failure involved a missed beat.

- **Faults/startup** records a Windows accessibility run that invoked the Takes toolbar during startup but found no Review button. The saved favorite and all five performance files survived. Opening the same copy again restored frame 50,717,810. The check now waits for the toolbar and loaded rows to agree across two reads before issuing a single press. It reports opening the list only once it sees Review. Two separate extractions then passed twice each. The original cause of the missed UI action is unconfirmed. The take was paused.

The following older regression examples remain under **outputs/v0.2/Evidence**. They are historical failure traces.

- **Faults/load29** records a rapid choice that left the old stopped MP3 on deck 1. Numbering local selections inside the Rust session fixes the duplicate revision. In the new check a keypress and a demo load in one UI task advance deck 1 twice and leave both correct edits paused.
- **Faults/clock-23** records the shared four-deck trial where four control events arrived late. The largest discrepancy was 149.5 ms. **Faults/live26** records a 34.625 ms fader discrepancy. **Faults/beat26** records a cut that missed the intended beat by one beat. **Faults/live28** records a later automation error. Both outputs agreed but a second screen read before submitting a manual move delayed it by 879 ms against the intended beat. The driver now presses the same mixer keys in both modes, with the optional grid off for manual play. These trials failed. The newer tests compare every applied move at both software outputs and retain the local frame, beat and timing at a failure. Windows now schedules the room control and socket threads as multimedia playback, separate from the audio thread.
- The original connection and handoff failures from the first build remain in **outputs/Evidence**. That earlier build has its own report and traces.

Use a new destination name for each run. The commands below test the current build. They do not reproduce a particular amount of system load.

~~~powershell
. ./init.ps1
npm run check
./Scripts/pair.ps1
python Tests/windows-pair.py work/reconnect-check
python Tests/layout.py work/rerun-flx outputs/v0.6.2/Selecta flx10 flx10-resume flx10-plus flx10-restart
python Tests/controller-room.py work/rerun-flx-room outputs/v0.6.2/Selecta
python Tests/live-pair.py work/controller-rooms outputs/v0.6.2/Selecta --flx10
python Tests/live-pair.py work/independent-clocks
python Tests/live-pair.py work/optional-grid outputs/v0.6.2/Selecta --beats
python Tests/long-set.py work/rehearse-again
python Tests/action_clock.py work/rehearse-again
node Scripts/check-delivery.mjs outputs/v0.4
~~~

Use **Tests/gesture_clock.py** with a trial's host or friend reference directory to compare the two outputs again. Add **--beats** for the optional grid. The reports cover what the app rendered at each endpoint. Physical headphones, unplug behavior, controller response and two-computer timing need real equipment. See [Hardware.md](Hardware.md).
