# Verify a Selecta room

Run the [Windows checks](BUILD.md) to produce local evidence. Paths under `outputs/` refer to files generated for the named build. The source download omits those local results.

## 0.6.6 Key Lock

Two Windows processes on one computer joined the hosted relay with separate generated tracks. Deck 2 played three close notes with Key Lock on at the speed change from 164 to 174 BPM. Both master recordings kept the 1,002, 1,028 and 1,056 Hz notes. In the one-second measurement, the corresponding faster pitches were 47.6, 51.7 and 51.4 dB below them.

After one guest reconnect and a change of leader, the overlapping recordings matched over 261,120 stereo frames. Neither client reported a hold during playback. Rebuilding each set from its controls and original files matched its WAV sample for sample, including both channel entries and nine jumps into the mix per recording. See the [hosted test commands](BUILD.md) and [signal checks](../engine/tests/key_lock.rs). This run did not test separate computers, controllers or speakers.

## 0.6.5 room codes

Run the [hosted checks](BUILD.md) in fresh output folders. The relay is live. Both checks generate their own test signals. They do not use your library.

* The first test held audio for 3,456 frames when moving the clock. The fix gives the next leader time to prepare while the current leader keeps sending audio. In the repeat, the first two clients matched over 528,040 frames with no holds during playback. A third client joined while music was playing.
* In a separate Windows test, two copies of Selecta each imported a different file with the same name, one at 44.1 kHz and one at 48 kHz. A guest reconnected and took over the clock at frame 381,821. Both recordings matched over all 257,140 common stereo frames. Neither player reported a hold during playback.
* Check `proof.json` for the common recording interval, action frames and app hash. Use `--inspect` on the same folders to recheck saved files without contacting the relay. The test checks the first audible sample, silence during headphone cue, both pitches and the gap after each pause.

Two later checks found issues that a WAV comparison alone would miss.

* After a deliberate disconnect, the guest reconnected a second time while loading. One capture traced this to the audio sender at frame 149,104. The offline test `slow_upload_keeps_one_complete_websocket_frame` holds a TLS writer full and verifies that the sender waits without duplicating the block.
* The guest held output for 480 frames during a 45.24 ms gap in timing updates. The internet buffer now reserves 96 ms including transit. The test `internet_reserve_survives_six_intervals_between_confirmations` simulates a 48 ms gap at different points between device callbacks.

The Windows rerun matched 262,771 stereo frames with one deliberate reconnect and no holds during playback. A separate test involving new arrivals still detected a 4 ms hold at frame 367,929 after the clock transfer. Timing messages were 69.92 ms apart. The relay now schedules cleanup of unanswered connection attempts without waiting for a storage write before forwarding clock messages. The test logs the room frame for each join, removal and code check.

On the updated relay the first two clients matched 626,880 frames. The late arrival matched 24,832 frames. No client held output during playback. One waited for two timing updates before either track started (5 ms and 130 ms). A separate Windows run recorded a 135 ms wait starting 6,176 frames after both decks paused. A clean repeat cannot establish the cause of the earlier gap or guarantee uninterrupted playback on other connections.

**Delayed clock test.** Run the hosted rehearsal with `--timing-gap`. The guest discards 24 consecutive primary clock reports while both decks play. The original test held 3,600 frames at room frame 169,748 and disconnected. The first backup also failed because it waited behind queued audio pages. Room 2.7 sends a small copy between pages. In the repeat it confirmed 9,131 extra frames. The first two clients matched over 660,734 stereo frames and the late arrival matched over 28,415. All three had zero holds. The test omits only timing messages. A connection that loses both paths or a control change can still interrupt playback.

**Compatibility.** A 2.7 desktop created the room. A 2.6 desktop joined with the code, reconnected once and took over the clock at frame 346,356. The first desktop reported 2.6 after the switch. They matched 246,240 common stereo frames and neither reported a hold. The 2.6 participant received no backup reports.

**Portable build.** The 0.6.5 ZIP passed the two-process check with room 2.7 on both sides. Joining with a bad code kept the local deck intact. The two processes shared different edits, switched leaders at frame 334,498 and matched all 240,295 common stereo frames. No recorded output waits, missed pages, repeated starts or cue leakage were detected.

These runs used one PC. Matching samples on the room timeline do not measure when two physical sound cards play those samples.

## 0.6.1 practice build

See the local report (`outputs/v0.6.1/Check.md`) and mix comparison (`outputs/v0.6.1/Checks/Room.json`). Two copies on one computer play different files. Both record at 48 kHz. The test swaps the virtual 44.1 and 48 kHz outputs, then compares the common frames of both recordings. Use a fresh output directory for each run.

~~~powershell
$stage = 'outputs/v0.6.2/Selecta'
python -B Tests/clock-rates.py work/practice-rates $stage
python -B Tests/clock-rates.py work/practice-rates $stage --check-only
python -B Tests/clock-faults.py work/practice-rates
~~~

The compressor changes the shape of a kick. The test counts kick envelopes, checks the first sample and follows the test tones through zero to compare processed output with uncompressed headphone cue. The last command delays cue by about half a millisecond and one master channel by 12 frames in memory. Both changes must fail the timing check. The captures stay intact.

## Earlier 0.5 evidence

Start with the test build (`outputs/v0.5.7/RESULTS.md`) and [the room guide](Rooms.md). The recordings use original music and generated signals. Personal library checks retain only aggregate counts, including the format summary (`outputs/v0.5.4/Evidence/Formats/PROFILE.md`).

## What counts as a match?

**The recorded mix** has one 48 kHz timeline. Controls are ordered at specific sample frames. Both room clients execute the same Rust mixer on the same audio. Each starts its own recording. Tests trim only the different recording lead-ins, use a known start or a saved room clock origin and compare the overlapping stereo floats byte for byte. There is no waveform search, time stretching or tolerance in this comparison. A separate test calculates the expected signals and levels from the original PCM and recorded control times. It would catch an identical wrong mix on both machines.

**Local cue** is independent. The private kick must reach the correct headphone bus. It may never reach the other DJ's cue or the master while the fader is closed. Recorded control times, rendered levels and last displayed positions are separate measurements.

**Device timing** is a different check. The software can delay a whole output when clock messages are late. It never advances one deck alone to mask a delay. An output stall can leave a continuous recording, so check the trial's wait counters as well as the files. The clock tests simulate five relative rates over 20 minutes and a stalled clock. They cannot measure headphone latency, speaker alignment or two physical computers. [Hardware.md](Hardware.md) lists the physical checks.

## Check a delivered copy

From the project root use PowerShell 7 and Node 24. These commands read local evidence without starting an audio device. The complete cross-check reads several GB and repeats the independent signal comparison on all twelve short room masters.

~~~powershell
./Scripts/verify-archive.ps1
node Tests/room.mjs formats doubles RoomDouble
node Tests/room.mjs group busy membership membershipExtra crowd presses shortPresses extraPresses full manual short extra
./Scripts/verify-v5.ps1
~~~

**Verify-archive** compares the ZIP to the unpacked inventory and rejects an unexpected profile. **Verify-v5** uses Python 3.12 and Node 24. It checks the separate practice copy, original edits, examples, measured controls, recorded windows, replay, local commands and room tests. Full recordings are directly accessible in **outputs/v0.5.4/Evidence**. Large immutable evidence files can be hard-linked to the matching capture in **work**. The ZIP and Practice files are independent copies.

To rebuild the illustrated guide (`outputs/v0.5.7/Guide.html`) from the staged player, sampler, room, folder and Beatport screenshots, run `node Scripts/guide.mjs`. It checks every image and local link before writing the page.

## Run fresh tests

Build as described in [README.md](../README.md). Use fresh names under **work**. Avoid overlapping timing trials and retain any failed run. Each **--lab** profile uses a separate data folder and simulated inputs. The screen test records only the client area of the window launched by that test. The normal-launch tests use Windows accessibility with a disposable copy marked **.isolated** and keep both the live decks and review audio paused.

~~~powershell
. ./init.ps1
npm run check
./Scripts/package.ps1
./Scripts/verify-room.ps1 -Run complete -Doubles -Sets
~~~

The room script extracts a fresh ZIP. Keep the clock computer awake.

| Option | What runs |
| --- | --- |
| Default | Generated formats and long edits, four clients reconnecting with and without a fifth copy under load, five clients with clock transfer and moderation at both 20 and 40 ms, 20 software participants, sampler, displays, headset graphics and analytics preferences. Also checks library discovery, faders, MIDI Learn, diagnostics, mixed device rates, motion under load, service fixtures and a simulated signed update. |
| **-Doubles** | Six more runs with manual controls, beat-timed buttons and simulated DDJ-FLX10 input. The DJs take turns starting their own recorders first. |
| **-Sets** | Two solo and two shared 20-minute rehearsals, first with manual Play and then with optional beat timing. The last two repeat the shared set using Short and Extra. Allow about 130 minutes with analysis. |
| **-SessionsOnly** | Skip the default tests and run just the selected doubles or sets. |
For routine changes, use focused tests and the fast check. Save timed sets for a release milestone or an explicit request. The fast check and CI share the same npm command. The Windows workflow is included for local inspection. It has not run on a hosted service.

For an individual test, start from a compiled release and choose the following as needed.

~~~powershell
. ./init.ps1
$stage = & ./Scripts/release-path.ps1
$stage = Join-Path $stage 'Selecta'
python -B Tests/music-files.py work/music-files
python -B Tests/sample-rate.py work/rate-check
python -B Tests/long-track.py work/long-files
./Tests/preview-memory.ps1 work/long-files work/long-previews
python -B Tests/room.py work/four-djs $stage
python -B Tests/room.py work/four-djs-busy $stage --loaded
python -B Tests/membership.py work/leadership $stage
python -B Tests/membership.py work/leadership-extra $stage --extra-buffer
python -B Tests/usage.py work/analytics $stage
python -B Tests/sampler.py work/cuts $stage
python -B Tests/headset.py work/overlay $stage
python -B Tests/displays.py work/text-size $stage
python -B Tests/deck-tools.py work/deck-controls $stage
python -B Tests/auto-library.py work/auto-library $stage
python -B Tests/library-resize.py work/resize $stage
python -B Tests/faders.py work/travel $stage
python -B Tests/midi-learn.py work/assign $stage
python -B Tests/diagnostics.py work/device-report $stage
python -B Tests/services.py work/connections $stage
python -B Tests/music-folders.py work/music-folders $stage
node Scripts/evidence.mjs music-folders music-folders
python -B Tests/beatport.py work/beatport $stage
python -B Tests/beatport-scale.py work/beatport-scale $stage
node Scripts/evidence.mjs beatport beatport beatport-scale
python -B Tests/group.py work/group-preview $stage
python -B Tests/tracklist.py work/tracklist $stage
python -B Tests/tempo.py work/tempo $stage
python -B Tests/wave-pixels.py work/wave-pixels $stage
python -B Tests/motion.py work/motion $stage
python -B Tests/pressure.py work/load $stage
python -B Tests/clock-rates.py work/device-rates $stage --loaded
python -B Tests/clock-rates.py work/device-rates $stage --check-only
python -B Tests/updates.py work/test-channel $stage (Split-Path -Parent $stage)
& target/release/room-check.exe "$stage/Crate" handoff
& target/release/room-check.exe "$stage/Crate" handoff --short-buffer
& target/release/room-check.exe "$stage/Crate" handoff --extra-buffer
& target/release/room-check.exe "$stage/Crate" 14 30000
& target/release/room-check.exe "$stage/Crate" presses
& target/release/room-check.exe "$stage/Crate" presses --short-buffer
& target/release/room-check.exe "$stage/Crate" presses --extra-buffer
python -B Tests/live-pair.py work/beat-buttons $stage --room --beats
python -B Tests/live-pair.py work/manual $stage --room
python -B Tests/live-pair.py work/midi-double $stage --room --flx10
python -B Tests/long-set.py work/solo $stage --solo
python -B Tests/long-set.py work/room $stage --room
python -B Tests/long-set.py work/room-short $stage --room --short-buffer
python -B Tests/long-set.py work/room-extra $stage --room --extra-buffer
python -B Tests/long-set.py work/solo-beat $stage --solo --beats
python -B Tests/long-set.py work/room-beat $stage --room --beats
~~~

- **Formats** compares generated tones and decoded stereo channels with an independent FFmpeg decode. AIFF includes 16-bit, 24-bit, alternate extensions, trailing ID3 fields and AIFC cases. **Sample-rate** generates 14 tones in separate stereo channels. Each 0.2-second measurement spans whole cycles inside a longer recording. It compares the actual result with the mathematical signal at 48 kHz, expecting silence for input above 24 kHz. Tests also drive 44.1 kHz WASAPI and ASIO callback code with virtual signals in different channels of the master and cue. Compare both with their expected 15 kHz and 9 kHz tones after accounting for the known filter delay. The long-file check compares known samples at three positions and hashes the inputs before and after. The personal collection was scanned separately with **music-profile.exe**. It reads file headers and tags and prints counts. It never plays a track.
- **Four DJs** supplies one different edit per client with the same title. It checks preview and privacy, loading beyond the first page, a private first kick, an interruption and catch-up, handoffs, the first DJ leaving, independent masters, restart and review without a friend's file. Only after all four copies close, **room-audio.mjs** checks each source against FFmpeg at the same sample positions. It reconstructs the four-channel mix independently in JavaScript and compares both channels of every master frame from the second DJ plus all six peak meters. As a negative control, the test must reject a leaked cue, a missing attack, a repeated start, the wrong edit under the same title and a 100 ms shift of deck 3. Each change happens in memory. The room trial also replays each DJ's own log through the Rust engine. The **Room/Reference** folder includes the generated edits and stereo reference data. **room-check** adds 14 observers to a six-person scenario using real private loopback connections in one process. One person joins after the first attack. The press times therefore have 19 measurements. They measure simulated callbacks. The 30-second extension keeps all four decks playing after a reconnect. The test compares every common stereo frame for each person against the reference and reads the audio thread’s wait counters directly.
- **Membership** runs five separate copies with asymmetric delays. Transfer ownership, assign a moderator, remove by decision and by vote, move the running clock three times, close the original app and admit a late DJ. Recording starts and ends independently. Compare every overlap by the saved room frames. A one-frame slip must fail. **handoff** also simulates an unreachable new clock and checks stale offers with each buffer.
- **Sampler** puts the edges on a known grid, compares the resulting cut with source PCM, records and restarts, exercises preview in headphones and shares one cut with a friend who lacks the edit. It moves the clock with an active sampler and empty decks. **Usage** saves opt-in and opt-out settings with network delivery disabled.
- **Display** drives real isolated Windows clients at the pixel sizes, WebView2 scale factors and app text sizes in [the test matrix](../Tests/display-cases.json). It checks visible song rows, control bounds and hit tests, and samples the shared mixer legend in the captured image. It leaves the OS settings unchanged. **Headset** loads the included OpenVR DLL without starting SteamVR, exercises the software D3D11 renderer and checks the texture bytes. It checks native redraw and master audio across a stalled interface. Physical screens and headsets remain separate checks.
- **Room response** tests all three room buffers. Each setting measures 100 warm starts for each of 0, 13 and 47 ms of added outbound delay. Each run uses two clients, separate libraries, 5 ms and 4 ms virtual buffers and five private headphone checks before opening the fader. The timer starts immediately before a Play request enters the Rust room code and stops when the first audible block returns. The sample position of the attack must agree exactly on both masters and the supplier’s headphones. This isolates the room from the additional time it takes a test window to notice a target and dispatch a click. It excludes the physical driver, controller and headphones.
- **Doubles** starts two copies with disjoint demo folders. The 13 and 47 ms delays affect the senders independently. Each process presses its own controls by observing its deck clock. Manual moves are checked against the nearest intended beat. Beat-timed moves must land on the indicated sample. The four independent room captures of that timed exercise must also match the 48-bar offline mix. See development faults (`outputs/v0.5.4/Evidence/Faults/DETAILS.md`) for failed beats and reruns.
- **Full sets** uses 870 bars at 174 BPM. The shared set assigns decks 1 and 3 to the first DJ, 2 and 4 to a friend. The next pair comes in before the previous pair goes out. Each deck has six starts and five changes of edit. **rotation.mjs** checks every recorded stereo sample, control side, edit identity, start, passage, local cue and meter against the original crate. At bar 754 the test holds the recording worker for 15 seconds while two channel moves continue. The GUI must warn, the queue must drain and the stored WAV must still match. Each **writer.json** contains the maximum pending frame count and queue limits. The short pilot holds the writer at bar 18. **Manual20** uses direct Play. **Short20** and **Extra20** repeat the shared run with 12 and 40 ms room buffers respectively. Each window logs the frame it saw, the time its state read took, and time from that observation to the actual button click. **Desktop20** uses Quantize for the 23 subsequent starts and leaves the faders and pauses manual. The test driver presses each button using only its own local view of the running set. **start-lines.mjs** checks the expected tempo master at each start. During an overlap the previous pair’s lead stays in charge until it stops. The test reconstructs its position using its starting cue and elapsed frames, and requires every beat-timed start to land exactly on that grid. The new pair’s starts should be two bars apart. Separately rounded source cues can move that interval by one frame. [The regression test](../Tests/start-lines-check.mjs) includes a one-frame miss where a different playing deck would appear exactly on time. **worstActionMs** includes setting up a silent fader after loading a replacement track. It measures time from the planned bar and cannot establish button latency. **replay-check** reconstructs from the moves and source files. **aligned-masters.mjs** checks the two master recordings. Use **--pilot** for 54 bars or **--analyze-only** on a completed capture to repeat analysis.

### Check an offline playlist

The Music folders test opens two isolated Windows sessions. It compares a 44.1 kHz MP3 with a 48 kHz FLAC, checks the selected file against its original bytes and verifies the choice after restart. It also tests a new file arriving with the dialogs closed, a new AIFF on restart, a muted edit, repeated playlist entries and pausing the scan during playback.

The Beatport tests use generated audio and an offline account service. They open saved lists and pasted links, confirm a specific edit, play a short preview, wait for a browser download to finish and check a restart. The final load must leave the fourth deck paused. A fifth load must change nothing. The download test includes two complete files of the right duration and ID with conflicting embedded credits. Neither may reach the music folder. The large collection test builds its own database from counts, without any personal titles or paths.

**Tests/music-files.py** compares excerpts with the same section of full playback. **Tests/preview-memory.ps1** runs validation and previews against the long files, checks their hashes again and records peak memory for the standalone decoder process.

### Reproduce a recording interruption

This test deliberately interrupts the receiver. The regular 20-minute test still fails on any audio gap.

~~~powershell
python -B Tests/long-set.py work/receiver-delay $stage --room --pilot --beats --recovery
if ($LASTEXITCODE) { throw 'Keep the failed run for inspection' }
node Scripts/evidence.mjs recovery receiver-delay
node Tests/room.mjs recovery
~~~

The offline check reads both WAVs from each first Play. It verifies each launch against the playing deck’s grid and finds the other DJ’s fader moves during both pauses. If a press misses a beat, **faults.json** lists the observed clock, read time, intended frame and recorded frame. A zero difference between the two DJs can still mean that both missed the intended beat.

The test pauses one computer’s processing of incoming messages for 185 ms and 245 ms. A friend moves a channel fader during each pause. The second pause also overlaps a 15-second recording writer stall. Compare both masters from the first Play through bar 54. **recovery.json** reports the two intentional device silences and where the mixer caught up. **faults.json** includes the positions in the recording and the command to repeat the trial. **workload.json** has system-wide CPU and available memory samples, without process names or personal data.

## Before updating an installed copy

Use two extracted, verified packages under **work**. These examples use a copy of 0.5.5 and the new app. Each test launches its own profile. Neither command needs a personal library or controller.

~~~powershell
. ./init.ps1
$prior = 'work/previous/Selecta'
$current = Join-Path (& ./Scripts/release-path.ps1) 'Selecta'
./Scripts/ui.ps1 -RunName upgrade-replay -UpgradeFrom $prior -App $current
python -B Tests/profile-upgrade.py work/upgrade-controls $prior $current
node Scripts/evidence.mjs upgrade upgrade-replay upgrade-controls
node Scripts/evidence.mjs screen upgrade-replay
./Tests/installer-payload.ps1 -Run setup-files
if ($LASTEXITCODE) { throw 'Setup files differ' }
Copy-Item work/setup-files/receipt.json (Join-Path (& ./Scripts/release-path.ps1) 'Evidence/Checks/payload.json')
~~~

The first command records in the earlier build, reviews the two entries in the new one, retries at the saved cue and checks the original event and level files for changes. The second checks personal cues through an XML refresh, the controller replacement, saved mixer settings and the layout lock. The payload check uses 7-Zip to extract Setup under **work** and compare every application file to the verified portable ZIP. The [installer rehearsal](Installation.md#verify-a-build) checks the program, shortcut and backup separately.

The screen check compares the replay against the two window captures. It works with the virtual audio outputs. Use the separate WASAPI probe for hardware checks.

To exercise a Windows upgrade under real folder locks, use an earlier verified package in **work/previous** and a fresh rehearsal name.

~~~powershell
./Scripts/installer.ps1 -Trial previous -Rehearsal upgrade-locks -Seed
./Scripts/installer.ps1 -Rehearsal upgrade-locks
./Scripts/verify-install.ps1 -Rehearsal upgrade-locks -ExerciseLocks
~~~

Holding either program folder open prevents the change. Both failures must leave the old executable and any unrelated files in place. A brief lock must clear during Setup and let the upgrade finish. An earlier interrupted extraction stays untouched.

## Check the downbeat and the bass separately

Use a fresh output folder. This exercise generates original audio and never opens a personal collection.

~~~powershell
. ./init.ps1
cargo build --offline --locked --release -p selecta-engine --example rhythm-lab
python -B Tests/phrase-audio.py work/phrase-examples --check
~~~

Open **work/phrase-examples/Phrases.html**. In each trio the melody and drums stay fixed while the first bass entrance moves by zero, four or eight beats. The second drop always lands on the phrase. **scores.json** compares both drops to their original timing at 48 kHz. **pickups.json** also shifts the leading silence in whole waveform bins with 23 variations per example. Each position must fall within 30 ms and each tempo within 0.01 BPM. The **--check** switch fails on any miss after producing the files.

When an authorized local evaluation cache is available, **python -B Tests/cue-coverage.py work/name-of-cache** compares audio-only suggestions with the same edits on an existing straight grid. Only the second pass sees the BPM and downbeat. Neither pass receives saved cue labels. The output contains group totals. How to read the results (`outputs/v0.5.4/Evidence/Analysis/READING.md`)

## Check the player under load

- **Window and waveform.** The motion test records animation callbacks and the drawing worker’s submissions. The motion trial sends a sequence of channel fader positions. The fader test separately exercises pointer moves. Five 96 ms pauses block the window while the mixer and waveform worker continue. Four track replacements on decks 3 and 4 check that the first two decks keep playing. The replay is rebuilt from the local moves and source audio, including seeks to individual entries. These measurements exclude the monitor and physical controls.
- **Browsing.** The pressure test adds a synthetic 18,539-track library, 24 searches, three sorts, a 2048 × 1024 offscreen graphics workload, a generated 1080p60 encode and about 80 Mbps of local traffic. A 240-frame block at 48 kHz gives the mixer 5 ms. The report separates render time from the interval between calls. A delayed callback can miss its deadline even if the mixer only takes a fraction of a millisecond.
- **Reconnect under load.** Run **Tests/room.py** with **--loaded** for the four-person trial with a fifth copy running the pressure test. Each room participant has a separate music folder. The fourth reconnects while the music continues. The test checks that recording finishes while graphics, network and encoder work are active. Compare the common audio, the first three participants’ earlier audio, the private cue, replay and the clock waits. Compare **Evidence/BusyRoom** against **Evidence/Room** for the separate pass without this load. Run `node Scripts/evidence.mjs room complete/circle-busy loaded` after the default trial to collect this evidence.
- **Two rates.** With **--loaded**, two additional processes run a room while a separate copy performs the pressure test. One virtual output runs at 44.1 kHz, the other at 48 kHz. The next pass exchanges rates. Channels carry distinct continuous tones with pulses every half second. The check measures the first kick, gaps, timing, cue isolation and agreement between local masters. Use **--check-only** to remeasure the saved files without launching another app. A wrong build hash fails before the recheck.
- **Player evidence.** `node Scripts/evidence.mjs player complete` copies the approved reports, traces, audio and window images from the complete test run into **Evidence/Player**. The checker compares the executable, ZIP, screenshots, overlapping audio and device data with those reports. Synthetic service tests use local fixtures. They cannot verify account access or a production connection.

## Other desktop and controller trials

~~~powershell
. ./init.ps1
$stage = Join-Path (& ./Scripts/release-path.ps1) 'Selecta'
./Scripts/ui.ps1 -RunName windows-retry -App $stage -Probe
python -B Tests/desktop.py work/windows-controls $stage
python -B Tests/windows-pair.py work/windows-match "$stage/Selecta.exe"
python -X utf8 -B Tests/layout.py work/windows-views $stage
./Scripts/pair.ps1
./Scripts/verify-controller.ps1 -Run windows-controls-midi -App $stage -Paced
~~~

The UI script imports a generated MP3, FLAC and WAV, edits a grid and cues, records a replay without WAV, closes the program, restores it, exports the example and retries. It compares the delayed fader image with the displayed-state log. The probe opens a paused WASAPI output. **desktop.py** checks 100 synthetic pointer presses. Its virtual cue clock excludes the physical button, driver and headphones.

The **Matching files** regression uses two different edits of the same title, a stale load and a dropped connection. The lower-level pair test injects 13 and 47 ms of delay, holds a superseded decode for 850 ms and its replacement for 380 ms, then repeats Play requests and checks for a single first kick. It writes its logs in the matching build's **Evidence/Pair** directory.

The controller check uses generated MIDI. **-Paced** measures eight 12-second workloads, including four-deck playback through 44.1, 48 and 96 kHz virtual interfaces. It separates callback processing time from how late Windows woke the test thread. Add **-Spec** with a local copy of the [manufacturer's E1 list](https://downloads.support.alphatheta.com/software_info/dj-controllers/DDJ-FLX10/DDJ-FLX10_MIDI_Message_List_E1.pdf) and put Poppler's pdftotext on PATH to compare MIDI addresses. The PDF is never packaged. A message address in the list is separate from implementing an exact hardware interaction. See [the controller guide](DDJ-FLX10.md) for limits.

## Open saved recordings in a clean program

With the staged evidence in place, the following commands build new disposable profiles. The local tool test for a shared recording removes the audio, keeps only the friend's subset of the crate metadata and changes a current title. Saved labels and DJ names must still match the recording.

~~~powershell
. ./init.ps1
node Tests/room-history.mjs check-names
node Tests/playlist-scale.mjs check-order --collection
./Tests/collection-window.ps1 -Run check-desktop -Fixture check-order
./Tests/long-review.ps1 -Run retry-example -Case Example
./Tests/long-review.ps1 -Run retry-shared -Case Shared -LinkTestAudio
./Tests/long-review.ps1 -Run retry-solo -Case Solo -LinkTestAudio
./Tests/long-review.ps1 -Run retry-practice -Case Practice -LinkTestAudio
~~~

The playlist check creates 23,047 synthetic records, exercises title and exact edit search, replaces the full playlist order and simulates competing writes. **Collection-window** then opens another copy of the ZIP and searches that generated collection by title and artist, including two tracks with the same title and non-Latin artist names. The measured waits include Windows accessibility queries and polling. It checks that all four pane searches and the complete playlist order survive restart.

Each desktop review trial checks a known return, closes and reopens the desktop, verifies the favorite, compares the exported entry with the first measured frame and retries at the saved cues. The new recording must be offline, separate and paused. Older recordings must keep their original hashes. The practice trial also checks all three annotations for the return and three controller notes.

The release stores the verified overlap data and a CSV of pairs (`outputs/v0.5.4/Evidence/LocalTool/overlaps.csv`). Run **./Scripts/plot.ps1 -Plot Set** or **-Plot Double** to render the charts from that local evidence using a disposable browser profile.
