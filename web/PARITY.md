# Browser parity plan

What it would take for the website to do what Selecta for Windows does. The listener (milestone 1), room interaction (milestone 2), slice 1 (practice on the demo crate), slice 2 (your own music) and slice 3 (taking a deck in a room) are done; see `README.md`.

## Track parts

The browser uses the shared engine's Instant split. Click a part to toggle it, Shift-click to solo it, or use the Solo buttons in Track parts. Select the solo again to restore all three parts. Part EQ uses the same mixer controls on both platforms.

Studio preparation still requires the desktop ONNX worker. The browser has no model runtime or local Studio cache and cannot contribute matching prepared regions to a room. It keeps the Instant split available without running inference on the audio thread.

After building the browser WASM, run `node web/check-stems.mjs` to check stereo output for each solo, silence with every part muted, restoration and Part EQ.

## Slice 1: practice in the browser (done)

`practice.html`, linked from the home page as **Practice**. After **Start practice** the tab generates the demo crate and shows the desktop UI from `src/`, unchanged. A person can load demo tracks, see waveforms, play, pause, cue, nudge, beat jump, loop, change tempo, sync, key lock, use trim, 3-band EQ, channel faders, the crossfader and master level, watch the meters, and play with mouse and keyboard. The footer says "Set up cue", as the desktop does with one stereo output.

How it is built:

- **`desk/` (`selecta-desk`)**, a new workspace crate shared by `src-tauri` and `web/wasm`. Moved, not copied, from `src-tauri/src/desk*`: the control rules (`Core::control`, `submit_control`, `first_free_deck`), the desk view (`Core::view`), `shown`, phones, pads and banks (`Bank`, `Pads`, `Core::pad`, `pad_view`, `prepared`), grid edits (`regrid`, `edited`), the display path (`motion.rs`: waveform, part window, transport view), input provenance, deck preferences (`preferences.rs`), the speaker level ramp and the default jump sizes. The desktop `Desk` holds a `Core` and dereferences to it, so its other 11,000 lines did not change.
- **One seam, `Platform`**: what the core asks of the computer (pending file checks, line inputs, a running output, microphone, private edits, sampler cuts, grid jobs, jump sizes, hot cues). `Desk` implements it from its audio, MIDI and catalogue; the browser supplies its own local speaker and headphone routing. Storage is `preferences::Store`: a file written by a thread on Windows, IndexedDB in the browser.
- **`Session::polled`** in `room/`: the offline coordinator without threads. Nothing happens until `pump`, which commits requests and runs loads inline. The desktop still starts `Session::solo` with its threads.
- **`web/wasm/src/desk.rs`**: the browser desk on the shared core and the demo crate. `demo::study` makes each track's WAV bytes and samples, so the IDs, rows, samples and waveforms are the desktop's (checked by a native test against `demo::generate` and the decoder).
- **Threading.** The desk runs in the AudioWorklet next to the mixer, as the listener does, with no `SharedArrayBuffer`: the page's commands arrive as messages between render quanta, and the mixer's event queue hands changes to the audio, as on the desktop. No cross-origin isolation is needed, so hosting needs nothing new. Moving the desk to a Worker with a shared ring is the upgrade if command handling ever shows up in the load.
- **`web/src/tauri.ts`** stands in for `@tauri-apps/api/core` (a Vite alias in `web/vite.config.ts`). It reads the command table below from this file at build time, answers each command from the desk, the page, or with the row's reason. A tab has no window, so the window buttons are hidden; the MIDI button opens Web MIDI controller settings. The title bar has a browser recorder. Native device settings and MIDI Learn are hidden.
- **wasm SIMD** (`+simd128`, rustfft's `wasm_simd`) for key lock. Every current browser has it.

Measured (`web/check-practice.mjs`, `web/bench-practice.mjs`, headless Edge and Node on this machine):

- Two decks with key lock on, tempo apart: 0.064 ms per 128-frame quantum on average (2.4% of the 2.67 ms quantum), 0.32 ms at the 99th percentile (12%), 0.91 ms worst (34%) in Node (`bench-practice.mjs`, `performance.now()`). Inside Edge's AudioWorklet only a 1 ms clock is available: summed per second it read 0.7% and 4.7% on average in two runs, never above 10% in any second. Command handling (snapshots every 32 ms, controls) adds about 6 ms per second on the audio thread, between quanta.
- The reference mix (the 174 BPM double from `room/src/bin/rehearse.rs`, played with the UI's keys and buttons) rendered again by the native engine from the browser's events: 72 seconds, every 10 ms envelope within 2.3e-7, every sample within 6e-8 (one float step). No second is bit-identical: wasm uses Rust's maths library, not the Windows C runtime.
- Opening practice takes about 8 seconds: generating four 132-second studies dominates (about 1.1 s each natively). Generating them in parallel Workers would bring it near 2 s.

## Slice 2: your own music (done)

On the practice page a person can add their own WAV, FLAC and MP3 files and play a real set with them. **Import folder once…** (or **Import folders & playlists…**) picks a folder: Chromium remembers it (`showDirectoryPicker`); other browsers read the folder's files for this visit (`<input webkitdirectory>`). Files or folders dropped anywhere on the page are added too. The start screen says: "Your tracks are read on this computer, never uploaded or changed." The library is the desktop's: list, search by title and artist, filter by key and by a percentage around a BPM, sort, tags from the files (title, artist, BPM, key), manual edits, a folder per import. Missing grids are measured on a Worker after an import. Decks get the waveform, BPM, an editable straight grid, memory and hot cues (through `Platform::hot_cue`), loops and the rest of slice 1. The catalogue (rows, cue notes, grids, beat jump sizes) is kept in IndexedDB and is there after a reload; a remembered folder then needs one click on **Reconnect your music folder** (a bar at the bottom of the page) before its tracks play, because the browser asks again each visit. Files dropped one by one are for that visit only: after a reload their rows stay and loading one says to drop it again.

How it is built:

- **Moved into `selecta-desk`** (`desk/src/catalog.rs`, `desk/src/grids.rs`), out of `src-tauri/src/desk/catalog*`: cue notes (`Notes`, manual fields, cue styles), the cue rules (`point`, `add_cue`, `style_cue`, `change_cue`, `hot_pad`, `memory_cue`, `adjacent`, `cue_edit`, `select_point`, `nearest_memory_beat`), cue suggestions (`on_grid`, `adopt`, `suggestions`), beat jump sizes (`jumps`), admitting a scanned file (`admit`) and the tempo queue (`grids::Queue`, `missing`) with its tests; `exchange::Cue` is now `catalog::Cue`. The desktop's `Catalog` keeps what is about other libraries (rekordbox, Serato, VirtualDJ, Beatport, playlists, privacy) and passes its imported cues to the shared rules. Preload, cuts (sampler) and clips stay in `src-tauri`: nothing in this slice needs them.
- **The engine reads bytes** (`engine::scan_bytes`, `decode_bytes`, `Clip::with_wave`): the same symphonia code as `scan` and `decode`, on a file read into memory. The resampler's frame arithmetic is now 64-bit: `usize` is 32 bits in wasm and long files at 44.1 kHz overflowed it.
- **Loads wait for their clip** (`room`): a polled `Session` no longer decodes in `pump`; a load waits until its clip is in the library's cache (`Session::wanted`, `refuse`), so nothing is decoded on the audio thread. `Library::measured` takes the Worker's tempo measurement, `Library::release` lets go of clips no deck holds.
- **The page** (`web/src/music.ts`, `folders.ts`, `decode-worker.ts`): keeps where each track's file is (folder handles and file handles in IndexedDB, picked files in memory), reads tags and edit IDs on Workers, and when the desk wants a track decodes it on a Worker and posts the samples, waveform and measurement to the worklet. The worklet copies 2 MB per render quantum into the desk's memory (`desk_clip_*`), so a long track never holds up the audio. Workers end after each job, so their memory goes back.
- **Track identity** is the desktop's: the edit ID is the SHA-256 of the file's bytes, computed by the same Rust, so a browser and a desktop agree on tracks, frame counts and sample positions (what the room protocol shares).
- **Practice opens at once.** The desk opens without the demo crate; its rows are made on four Workers in parallel the first time and kept in IndexedDB for this build; a demo's audio is made on a Worker when a deck wants it.
- **Unavailable menu items** are disabled with the reason as a tooltip: `src/menus.tsx` asks one function, `selectaUnavailable`, which the page answers from the command table and the menu table below. The desktop defines no such function.

Decoders: the desktop's own (symphonia), compiled to wasm; no WebCodecs or `decodeAudioData`. `web/check-music.mjs` decodes one file of each format and rate natively and with the Worker's code: the edit IDs, rows, frame counts and peaks are identical for all; WAV and FLAC samples are bit-identical at 44.1 and 48 kHz (the seven-minute FLAC too); MP3 samples differ by at most 9e-7 (under a 16-bit step, 3e-5), from the maths library in the MP3 synthesis, and one waveform byte differs in one file. In Node the wasm decoder takes 0.3–1.0 s for a 4–7 minute track.

Memory: the tab holds decoded audio only for the tracks on its decks and the one arriving: when a clip arrives the desk drops every clip no deck holds. Nothing decoded is stored; a track is decoded from its file each time it is loaded. IndexedDB holds the catalogue (JSON), the demo rows and the folder and file handles, never audio. Wasm memory does not shrink, so the worklet keeps its high-water mark: loading all 31 generated tracks (3.5–7 minutes each) one after another onto deck B, with deck A loaded, it peaked at 529 MB and stayed there. A seven-minute track is 161 MB decoded. Workers peak at about four times the file plus the decoded track, then end.

Measured (`web/check-music.mjs`, headless Edge on this machine, 31 generated tracks: 10 WAV, 11 FLAC, 10 MP3, with known tags; `web/make-music.mjs` makes them):

- Adding the 31 files through the page's file input: 1.05 s until the library listed them; the 10 untagged WAVs' tempos were measured in 6.5 s, all exactly right. Title, artist, key and BPM tags read for every file.
- Search ("Study 1", "Test H"), the key filter (8A: 3 tracks) and key + 126 BPM ±6% (1 track) through the pane's own fields, matching the expected counts.
- Load while playing: deck A playing, the seven-minute FLAC loaded onto deck B. The Worker decoded it in 0.43 s; it was playable with its whole waveform 0.65 s after the desk asked for it (0.93 s from the key press); the waveform arrives with the audio, so both times are the same. On the audio thread, per second: 0.6%, 4.4%, 1.1% and 1.1% of each quantum; one quantum read 5 ms on the worklet's 1 ms clock, in the second its memory grew from 258 to 412 MB for the new track; Chromium's `playbackStats` counted no underrun during the load (3 before it, all at startup). Every own track loaded in turn: median 0.76 s to playable, slowest 2.8 s.
- A two-deck mix of a FLAC and an MP3 (play, the second deck in, bass swap, crossfader), with a hot cue, a memory cue and a grid edit on the way, recorded and rendered again natively from the same files (`practice-replay` with the music folder): 17 s, every 10 ms envelope within 3.1e-7, every sample within 5.4e-7 (the MP3's decode difference).
- After a reload: 35 rows, both cues and the grid edit kept.
- Practice opening (`check-practice.mjs`): the decks are usable 0.24 s after **Start practice** (slice 1: about 8 s); on a first visit the demo crate is listed after 3.3 s, while four Workers make its rows; on the next visit both take 0.17 s. The slice 1 reference mix still passes: envelopes within 2.3e-7, samples within 6e-8.

## Slice 3: taking a deck in a room (done, hosting stays on Windows)

From the browser a person can now be a DJ in a room. In **Practice**, **B2B** opens the desktop's own dialog (name step, then join): **Join with a code** or a public room. **Start a room** is disabled with "Start a room needs Selecta for Windows" (see Hosting). On the listening page, a listener who asks to play and is accepted becomes the desk in the same page, without a reload: the practice desk opens beside the listener, joins as the same person (the clock keeps their place and their new access) and the desktop UI replaces the listening view. In the room they take a free deck, load their own WAV, FLAC or MP3 or a demo, and play it with the room's rules: sync, tempo, cues, loops, EQ, faders and crossfader, quantized presses, the deliberate handoff of a live deck, owner and moderator controls, votes, reactions, requests, previews and private tracks, through the same Rust as the desktop. A clock offered to a browser DJ is declined with "Keeping the room's time needs Selecta for Windows."

How it is built:

- **One room member, two drivers** (`room/src/stage/client.rs`). The desktop's member was split into steps (`linked`, `local`, `input`, `periodic`, `closed`) that its thread runs as before, and that `client/polled.rs` (`PolledRoom`) runs without threads: the page owns the WebSockets (`Action::Dial`/`Send`/`Close` out, `receive`/`closed` in), `tick` steps the keepalives, loads, the join's warm-up and the room's own checks, and every message is handled by the same `Client`. Time is milliseconds from the caller (the desktop reads its clock as before). The guest handshake of both lanes moved from the listener into `stage/guest.rs`, shared by the listener and the polled member.
- **Handoffs.** A clock handoff asks every DJ to open a second pair of sockets to the next clock: the polled member opens it through the page, waits for the next clock to confirm it, and moves at the cut, as the desktop does. Asked to become the clock itself, it says it can't, so the handoff is aborted and the room stays where it is.
- **Supplying a deck.** As on the desktop, the DJ who loads a track supplies its audio pages; the others play from those pages. The page decodes the track on a Worker when the room asks for it (`wanted`), the member publishes it and serves pages from it, paced as the desktop's pump paces them (one page every 36 ms on a relayed link). The member holds the decoded clip while the room uses it, so the tab's memory rule (drop clips no deck holds) never drops a clip the room still needs. Previews (next and hovered track) and private tracks work as on the desktop; private tracks are kept in the browser's catalogue.
- **Session glue moved, not copied** (`desk/src/session.rs`, `Core::enter`): what joining waits for (`admitted`), the room's own requests (`preview`, `lead`, `manage`, `react`, `annotate`) with the privacy check, previews on and off, and switching to a new session. `src-tauri/src/desk/session.rs` keeps only what is about Windows: starting `SelectaClock.exe` and the QA hooks.
- **The browser desk** (`web/wasm/src/desk.rs`) runs a polled room session in the AudioWorklet; in a room its output follows the room clock with the desktop renderer's rate follower (`listen::Device`, shared with the listener). The room's sockets live on a dedicated Worker (`web/src/room-sockets.ts`) wired to the worklet by a `MessageChannel`, so work on the page's main thread (the desk UI, a second tab of the same site) never holds up the room's timing reports: with the sockets on the main thread a 5-minute check reconnected five times.
- **Joining at "now".** Like the listener, the browser DJ joins with `Hello::skip`: the clock admits it with the audio around each playhead, and it warms its mixer from the last move before then, a bounded step per audio callback. Once live, it asks for the room's older moves, eight per answer. When it also has every page of the tracks the room had loaded, it mixes the set again, three times as fast as the room plays or as fast as two thirds of the audio thread's time allow, and takes over with the desktop's code (`room/src/stage/client/exact.rs`).

Timing. A DJ's presses are committed by the clock at a mixer frame and every member mixes the same frames, so a browser deck lands on the room's timeline exactly as a desktop deck does; the double below landed every step on its bar to the frame. What differs is when each computer's speakers play a mixer frame: every member plays them a fixed buffer after the clock (96 ms on the internet), plus its own output latency. The desktop does not compensate its device latency, so the browser doesn't either; it reports `AudioContext.outputLatency` (48 ms in headless Edge here) and `baseLatency` (10 ms). What a browser cannot know: the latency after the operating system's mixer (Bluetooth, a USB interface's buffer, an HDMI receiver) and whether `outputLatency` includes it; Chromium's value is an estimate.

Fixed on the way (same machinery):

- A listener that joined with the room code follows the room when the code changes (a DJ is removed): the clock sends the new code to listeners who proved the old one, and the page reconnects to the new room. Listeners from the public list still return through the list.
- A listener from the public list who is accepted as a DJ now learns the code like any DJ, so a code change or a handoff no longer loses them (desktop too).
- Passing the clock while a listener was connected stopped the old clock (sending the listener away cancelled the move, then the move went on with no proposal and panicked): the room ended for everyone. The listener is now sent away as part of the move (`room/src/stage/clock/handoff.rs`, with a test). Desktop rooms had this too.

### Hosting

Not shipped. A tab can't be a room's clock reliably, so **Start a room** says it needs Selecta for Windows:

- **The clock must never stall.** It sends the timing report every member's output waits for; 500 ms without one pauses everybody and they rejoin. In a tab only the AudioWorklet is free of throttling. Sockets, timers and Workers are not: Chromium freezes hidden pages after five minutes, its Memory Saver discards inactive tabs, laptops sleep, and main-thread work delays socket events (measured above: five reconnects in five minutes before the member's sockets moved to a Worker). A stalled DJ rejoins alone; a stalled clock stops the room.
- **Closing the tab ends the room.** The desktop keeps the clock in `SelectaClock.exe`, separate from the decks, so a DJ can quit and the room goes on, and moving the clock takes a planned handoff of about half a second in which every DJ reconnects. A closing tab can't run that (`beforeunload` can't wait for sockets), and a crashed or discarded tab gives no warning.
- **The relay has no browser clock lane.** A clock registers as the room's leader and accepts each guest on a socket the relay asks it to open (`edge.rs`); the browser lane (`v=1`) is guest-only. A leader lane for pages is a relay change and a deploy.
- **The clock is threaded.** `clock.rs`, members, transfer and handoff (about 3,000 lines) run a loop on `Instant`, one thread per accepted socket and a registration thread. Making it polled is a slice of its own, and would still meet the three points above.

### Measured

`web/check-room.mjs` (headless Edge and Chrome, a local relay, the desktop's room code in a native process as host, 26 December 2026). The host plays deck A with key lock at +2% and Auto gain. Other work used most of this computer throughout, and the browsers ran at the lowest priority. All 15 steps passed in both. In the last minute-long set the guest's sound had no gap. Earlier runs had 20 to 490 short ones: `wrangler dev` traces every message by default and held up the relay for seconds. The checks turn that off (`X_LOCAL_OBSERVABILITY`).

- **Join.** From opening the link to the first sound 1.4 to 1.6 s, the page load included. In Node two guests who joined at once after 3,000 moves were in after 0.4 to 1.5 s.
- **Load, play, double.** A file from the library on deck B, synced over deck A. In the double every move landed on its bar, error 0 frames, unless the computer held a press up past its beat. In the host's master B's beats stay 1.1 to 1.2 ms from A's, which is key lock on A.
- **The mix.** Before, the guest's 10 ms envelopes were off by 0.04 to 20% of the loudest one. From 77 to 117 s after joining, once the 13-minute track was downloaded and the set mixed again, they are within 3e-7. In Node, with a 7-minute track and 3,000 moves, it took 65 s, and 3 s after a drop of 2 s. A listener's stays at about 2% (median).
- **Scratch, talk.** The mouse scratch reaches the host at up to 7 times the speed both ways. A second guest hears the first while Talk is held, and not before or after.
- **Code change, drop, handoff.** The guest keeps its connection when the code changes. A listener whose connection drops right after is back within 13 s. One who was away when the code changed can't learn it. After a drop of its own the guest is back in 2 to 5 s. A DJ away for over 4 s comes back as a new person, on every platform: their decks are offered to others, and the clock can't move until the tracks they shared are loaded again or fully downloaded.
- **Asked to play, accepted.** The desk opens in the same page 0.6 to 1.7 s after the host accepts, with 0.5 to 1 s without sound.
- **Audio thread.** 7 to 12% busy with two decks, 25 to 31% while the set is mixed again. In Node, with every callback made four times slower, both mixes stay within two thirds of the time and the sound has no more gaps than before.
- **Memory.** Growing the page's memory 64 KB at a time stopped the audio thread for 1.3 to 4.8 s in a join on the busy computer, and the room paused its deck. Now 64 MB are kept free, and the longest stop in four joins was 0.15 s.

## The claim, checked

An earlier survey said the desktop UI (`src/`) reaches the backend only through `@tauri-apps/api/core` `invoke`, in about 90 commands across 8 files, so a Vite alias in `web/` could swap that import for a wasm "desk", and the work is a port of the platform-independent half of `src-tauri/src/desk*` (about 6,800 lines).

Checked on this branch (2026-12-18):

- **One import, eight files: true.** `@tauri-apps/api/core` is the only Tauri import in `src/`. It appears in `api.ts`, `motion.ts`, `rekordbox.ts`, `stem-wave.ts`, `tempo-test.ts`, `caption.tsx`, `headset.tsx` and `waves.tsx`. No events, window or plugin APIs. An alias in `web/vite.config.ts` can replace it.
- **Command count: more than 90.** Almost everything goes through one Tauri command, `request`, with a `cmd` field (`api.ts` `send`), dispatched in `Desk::command` (`src-tauri/src/desk.rs`). It has 117 arms, 17 of them `qa_*` test hooks, so 100 user commands. `main.rs` intercepts 5 more (`log`, `clip_copy`, `pick_native`, `diagnostics`, `display`), and 7 commands are separate Tauri commands for binary or hot paths (`caption`, `headset_pixels`, `stage_shown`, `transport_view`, `library_index`, `waveform`, `part_window`). About 110 entry points in all, used from 49 UI files (82 with the in-app test scripts) through `send` and `issue`.
- **Size: larger than 6,800.** `desk.rs` plus `desk/` is 13,348 lines, 11,156 without tests. About 5,700 of them are platform-independent (command dispatch, catalog, folders, grids, cuts, preferences, preload, session, tracklist, clips). The rest is Beatport (about 3,700), rekordbox (about 1,100), hardware, OBS, stems, clipboard and motion. The audio engine (`engine/`, 14,215 lines) and the room protocol (`room/`, 12,263 lines) already compile for `wasm32-unknown-unknown`: the listener ships both.
- **The swap is not the hard part.** The desk assumes threads, blocking sockets and a shared `Mutex<Live>` between the desk and the audio callback. `wasm32-unknown-unknown` has none of those without cross-origin isolation. That, not the command surface, sets the size.

## Command table

Every command the desktop UI can send, and what the practice page does with it. `web/src/tauri.ts` reads this table at build time, so it is the only list; `web/test/parity.test.ts` fails if a desktop command is missing from it.

- **desk**: answered by the browser desk (`web/wasm/src/desk.rs`, built on the shared `selecta-desk` crate) in the AudioWorklet.
- **page**: answered by the page itself.
- **later**: refused with the reason shown, until a later slice.
- **never**: refused with the reason shown; not planned for the browser.

| Command | Browser | What happens |
| --- | --- | --- |
| `snapshot` | desk | The browser desk answers it, as `Desk::snapshot` does: decks, mixer, pads, deck settings, one browser output. |
| `library` | desk | The demo crate and your own music: rows, cue notes and beat jump sizes, kept in IndexedDB. |
| `control` | desk | `Core::control` from the shared crate: load, play, cue, nudge, jump, loop, tempo, sync, key lock, trim, EQ, faders, crossfader, master, FX. |
| `phones` | desk | `Core::phones`. The worklet keeps the private cue, speakers and clean master on separate buses. |
| `shown` | desk | `Core::shown`. |
| `buffer_hints` | desk | Prioritize likely room audio positions for the current edit. |
| `settings` | desk | The shared settings history and choices, saved in IndexedDB. |
| `profiles` | page | Local profiles share tracks, beatgrids and cues. Settings and playlists stay separate. Switching reloads this tab and signs out of Vault. |
| `deck_setting` | desk | Deck preferences, saved in IndexedDB. |
| `stem_cache` | never | Studio stems need Selecta for Windows. |
| `edit` | desk | `Core::regrid`, `edited` and the shared cue notes: grid and track edits, saved in IndexedDB. |
| `bank` | desk | `Core::bank`. |
| `pad` | desk | `Core::pad`: beat jump, loop, FX, keyboard, key and hot cue pads (`catalog::hot_pad`). Sampler pads play saved cuts when their source is available. |
| `midi_view` | desk | `Core::pad_view`. |
| `speakers` | desk | Speaker level for this tab, saved in IndexedDB. |
| `spectrum` | desk | The mixer's spectrum. |
| `build` | desk | The wasm build's version. |
| `features` | desk | All desktop-only features off: stems, ASIO, FLX profiles, SteamVR, Beatport sign-in. |
| `transport_view` | desk | Direct command. `Core::motion`. |
| `waveform` | desk | Direct command. `Core::waveform`. |
| `part_window` | desk | Direct command. `Core::part_window`. |
| `log` | page | Notices go to the browser console; there is no crash log. |
| `display` | page | The tab's size and pixel ratio. The browser applies its own text size. |
| `selecta_analytics` | never | The browser sends opt-in events from the page. |
| `open_friends` | never | The browser opens account links directly. |
| `privacy_page` | page | Opens the privacy page in a new tab. |
| `repository_page` | page | Opens the Selecta repository on GitHub in a new tab. |
| `caption` | page | Direct command. A tab has no window: the window buttons are hidden and dragging the title bar does nothing. |
| `import` | page | A folder you pick, remembered where the browser can (Chromium), or its files for this visit. Read on this computer on Workers, never uploaded or changed. |
| `drop_files` | never | Drop files or folders anywhere on the page: the browser reads them itself. |
| `reveal_track` | never | Only the desktop can select a local file in Explorer. |
| `reference_file` | later | Select a local file for a reference in a private desktop playlist. |
| `soundcloud_search` | never | The desktop opens SoundCloud search in the default browser. |
| `soundcloud_connect` | later | SoundCloud account connection uses the desktop sign-in callback. |
| `soundcloud_set` | later | Linking or uploading a recording needs the desktop sign-in and local set files. |
| `soundcloud_playlists` | later | The desktop reads SoundCloud playlist metadata for private import. |
| `playlist_pick` | later | The single-playlist file picker uses the desktop library index. |
| `playlist_accept` | later | Importing one reviewed XML, M3U, SoundCloud or Selecta playlist is desktop-only. |
| `playlist_export` | later | Packaging a local playlist with optional audio and analysis requires desktop file access. |
| `prepare_local` | later | Reading ahead on hover is not in the browser yet: a track is read when you load it. |
| `previews` | desk | Previews of your next or hovered track for the room, off with Library → previews, as on the desktop. |
| `privacy` | desk | Private tracks: never previewed to a room, and loading one asks first. Saved in IndexedDB. |
| `playlist` | desk | Local playlists use the shared editor and persist in this browser. |
| `track_tags` | desk | Colored tags, optional parents and assignments stay in the local catalogue. |
| `cover` | page | Reads embedded pictures from local MP3, FLAC and WAV tags. Browsing never downloads audio for artwork. |
| `analysis` | desk | Tempo, grid and cue suggestions for a loaded track, measured by the Worker that decoded it. |
| `cancel_grids` | desk | Stops filling in missing grids. |
| `native_resolve` | later | Automatic library discovery and live database links need Selecta for Windows. |
| `xml` | page | Choose a read-only VirtualDJ database and saved lists. Only music added locally can play. |
| `cancel_xml` | later | Automatic library discovery and live database links need Selecta for Windows. |
| `cancel_import` | page | Stops reading a folder before anything is added. |
| `pick_native` | later | Automatic library discovery and live database links need Selecta for Windows. |
| `library_index` | later | Automatic library discovery and live database links need Selecta for Windows. |
| `cues` | desk | Memory cues, saved and hot cues, names and colours (the shared `catalog` module), saved in IndexedDB. |
| `pads` | desk | Beat jump sizes, saved in IndexedDB. |
| `mix_pair` | desk | Swap bass or change both Auto Mix faders on the same frame. |
| `play_all` | desk | Starts the selected ready decks together. Skips edits that changed. |
| `stop_all` | desk | Pauses or unloads the DJ's selected decks together. Skips edits that changed. |
| `dual` | desk | Links transport, jogs, loops and jumps on decks 1 and 3 or 2 and 4. |
| `computers` | never | Pairing your own computers and copying tracks between them needs the desktop app and its music files. |
| `pick_computer` | never | Pairing your own computers and copying tracks between them needs the desktop app and its music files. |
| `sharing` | desk | Browse, preview and load desktop shares as an admitted DJ. File downloads, hosting crates and trusted device grants require desktop. |
| `clip_open` | later | Samples and clips are not available in the browser yet. |
| `clip_close` | later | Samples and clips are not available in the browser yet. |
| `clip_preview` | later | Samples and clips are not available in the browser yet. |
| `clip_at` | later | Samples and clips are not available in the browser yet. |
| `clip_stop` | later | Samples and clips are not available in the browser yet. |
| `clip_wave` | later | Samples and clips are not available in the browser yet. |
| `clip_save` | later | Samples and clips are not available in the browser yet. |
| `clip_copy` | later | Samples and clips are not available in the browser yet. |
| `sample_open` | desk | Open a library track or picked file through the decoder worker. |
| `drop_open` | desk | Open a local track through the decoder worker for Drop Preview. |
| `drop_listen` | desk | Align two drops on the private headphone output. A separate cue route is required. |
| `drop_mix` | desk | Adjust preview volume and blend independently of the playing decks. |
| `drop_status` | desk | Read the audition position and renew its playback lease. |
| `drop_stop` | desk | Stop only the requested audition, including one waiting for a decode. |
| `sample_wave` | desk | Show the selected range at frame precision. |
| `sample_edit` | desk | Save a cut by source and range or share it with the room. Restore needs the original file. |
| `sample_listen` | desk | Preview on separate headphones or on idle speakers in solo mode. |
| `sample_stop` | desk | Stop the sampler preview. |
| `cue_listen` | desk | Preview an auto cue in solo mode on idle speakers or separate headphones. |
| `cue_stop` | desk | Stop only the requested cue preview. |
| `start` | later | Use Record or the folder in the title bar for browser recordings. |
| `record_phrases` | desk | Stores the current deck's phrase and section starts. Replay history stays on desktop. |
| `arm_recording` | later | Use Record in the title bar for browser recordings. |
| `disarm_recording` | later | Use Record in the title bar for browser recordings. |
| `stop` | later | Use Record or the folder in the title bar for browser recordings. |
| `record_flag` | later | Use Record or the folder in the title bar for browser recordings. |
| `takes` | later | Use Record or the folder in the title bar for browser recordings. |
| `recordings` | later | Use Record or the folder in the title bar for browser recordings. |
| `review` | later | Use Record or the folder in the title bar for browser recordings. |
| `review_range` | later | Open a desktop replay in Selecta for Windows to trim its set range. |
| `listen` | later | Use Record or the folder in the title bar for browser recordings. |
| `seek` | later | Use Record or the folder in the title bar for browser recordings. |
| `moment` | later | Use Record or the folder in the title bar for browser recordings. |
| `export` | later | Use Record or the folder in the title bar for browser recordings. |
| `retry` | later | Use Record or the folder in the title bar for browser recordings. |
| `tracklist_sources` | later | Tracklists need a desktop replay. |
| `tracklist_preview` | later | Tracklists need a desktop replay. |
| `tracklist_save` | later | Tracklists need a desktop replay. |
| `tracklist_copy` | later | Tracklists need a desktop replay. |
| `tracklist_package` | later | SoundCloud export needs a captured desktop master. |
| `soundcloud_upload_page` | later | Use the desktop export to open SoundCloud. |
| `room` | never | Start a room needs Selecta for Windows. |
| `join` | desk | Join a room by code or from the public list, or as the listener the host accepted. The page opens the sockets; the desk runs the room in the AudioWorklet. |
| `offline` | desk | Leave the room and return to practice. |
| `cancel_room` | desk | Stops a join that is still connecting. |
| `manage` | desk | Room roles, requests to play, votes, listing and settings: the shared `selecta-desk` room requests. |
| `lead` | desk | Answer or cancel a clock handoff. Taking the clock is refused: keeping the room's time needs Selecta for Windows. |
| `react` | desk | React to the room or a playing track. |
| `annotate` | desk | Chat with DJs, Alt-click to annotate a control, Alt-drag to draw or add Shift to pin. Clear your drawings from the smiley menu. Owners and moderators can clear the room’s drawings. |
| `preview` | desk | Previews of your next or hovered track, as on the desktop. |
| `pointer` | desk | Shared pointers, as on the desktop. |
| `public_rooms` | desk | The page reads the relay's list; the desk says which rooms this build can join. |
| `devices` | later | Custom MIDI mapping and desktop port settings need Selecta for Windows. |
| `midi` | page | Web MIDI pickup preferences. |
| `midi_decks` | page | Assign and select decks independently on each controller side. |
| `midi_pickup` | page | Save the default and per-control pickup modes in this browser. |
| `midi_ports` | later | Custom MIDI mapping and desktop port settings need Selecta for Windows. |
| `midi_patch` | later | Custom MIDI mapping and desktop port settings need Selecta for Windows. |
| `midi_check` | later | Custom MIDI mapping and desktop port settings need Selecta for Windows. |
| `calibrate` | later | Custom MIDI mapping and desktop port settings need Selecta for Windows. |
| `midi_options` | page | Calibrate jog turns, rim and platter sensitivity and dead zone with the same decoder as desktop. Port settings and custom mapping are desktop only. |
| `binding` | later | Custom MIDI mapping and desktop port settings need Selecta for Windows. |
| `diagnostics` | later | Diagnostics are not available in the browser yet. |
| `host` | never | Hosting a room's clock in a tab is not planned (see Hosting). Needs Selecta for Windows. |
| `audio` | page | Route master and cue to separate authorized outputs, or channels 1+2 and 3+4 on a multichannel device. |
| `asio_drivers` | never | ASIO, microphones and line inputs require Selecta for Windows. |
| `asio_inspect` | never | ASIO, microphones and line inputs require Selecta for Windows. |
| `desktop_cue` | never | Sending computer audio to headphones requires Windows loopback capture. |
| `desktop_cue_level` | never | Computer audio cue volume requires Windows loopback capture. |
| `audio_devices` | page | List permitted stereo outputs or request access through the browser output chooser. |
| `voice_key` | never | Push to talk from other windows needs Selecta for Windows. The page listens for the key itself. |
| `local_audio` | never | ASIO, microphones and line inputs require Selecta for Windows. |
| `headset` | never | The VR headset display. Needs Selecta for Windows. |
| `headset_state` | never | The VR headset display. Needs Selecta for Windows. |
| `headset_pixels` | never | The VR headset display. Needs Selecta for Windows. |
| `stage_shown` | never | The picture that goes out through Spout. Needs Selecta for Windows. |
| `obs` | never | OBS. Needs Selecta for Windows. |
| `obs_control` | never | Controlling OBS requires Selecta for Windows. |
| `visuals` | page | Edits browser-local shows, layouts, logos and media in IndexedDB. |
| `broadcast` | page | Sends Program and the clean mix to a paired local publishing gateway. |
| `camera` | never | The webcam is a layer of Stage's visuals, which run on the DJ's own computer. |
| `camera_frame` | never | Carries that webcam's pictures to Stage. |
| `stage` | page | The browser renders Preview and Program locally. No Stage server opens. |
| `agent_bridge` | never | Only the local desktop session can claim and answer agent requests. |
| `agent` | never | Local control for AI agents. Needs Selecta for Windows. |
| `beatport` | never | Beatport, Selecta and VRDex accounts. Needs Selecta for Windows. |
| `selecta` | never | Beatport, Selecta and VRDex accounts. Needs Selecta for Windows. |
| `selecta_apply` | never | Beatport, Selecta and VRDex accounts. Needs Selecta for Windows. |
| `selecta_send` | never | Beatport, Selecta and VRDex accounts. Needs Selecta for Windows. |
| `selecta_download` | never | Beatport, Selecta and VRDex accounts. Needs Selecta for Windows. |
| `selecta_vault` | never | Beatport, Selecta and VRDex accounts. Needs Selecta for Windows. |
| `vrdex` | never | Beatport, Selecta and VRDex accounts. Needs Selecta for Windows. |
| `vrdex_picture` | never | Beatport, Selecta and VRDex accounts. Needs Selecta for Windows. |
| `vrdex_sets` | never | Beatport, Selecta and VRDex accounts. Needs Selecta for Windows. |
| `stems` | never | Stems. Needs Selecta for Windows. |
| `updates` | never | The website updates itself. |
| `discord_activity` | never | Room activity uses a local connection to Discord for Windows. |
| `usage_settings` | never | Custom PostHog destinations are only available on Windows. |
| `usage_set` | never | Custom PostHog destinations are only available on Windows. |
| `feature_set` | never | The website is a release build; it has no development features. |
| `qa_arm` | never | Desktop test hook. |
| `qa_blocks` | never | Desktop test hook. |
| `qa_bus` | never | Desktop test hook. |
| `qa_code` | never | Desktop test hook. |
| `qa_cut` | never | Desktop test hook. |
| `qa_device` | never | Desktop test hook. |
| `qa_duplicate` | never | Desktop test hook. |
| `qa_invite` | never | Desktop test hook. |
| `qa_join` | never | Desktop test hook. |
| `qa_lights` | never | Desktop test hook. |
| `qa_midi` | never | Desktop test hook. |
| `qa_phase` | never | Desktop test hook. |
| `qa_read` | never | Desktop test hook. |
| `qa_release` | never | Desktop test hook. |
| `qa_room_code` | never | Desktop test hook. |
| `qa_room_delay` | never | Desktop test hook. |
| `qa_stall` | never | Desktop test hook. |
| `qa_workload` | never | Desktop test hook. |
| `qa_screen` | never | Desktop test hook. |
| `qa_guard` | never | Desktop test hook. |
| `qa_result` | never | Desktop test hook. |
| `qa_exit` | never | Desktop test hook. |

## Menu items

Menu items that lead to a refused command. The menus show them disabled, with the command's reason as the tooltip (`src/menus.tsx` asks `selectaUnavailable`, which `web/src/tauri.ts` answers from these two tables; the desktop app defines no such function). An item is named by its `id`, or by its name up to " · ".

| Menu item | Command |
| --- | --- |
| `music-folders-open` | `beatport` |
| `MIDI Learn…` | `binding` |
| `xml` | `pick_native` |
| `beatport-open` | `beatport` |
| `selecta-open` | `selecta` |
| `vrdex-open` | `vrdex` |
| `Record` | `start` |
| `Finish recording` | `start` |
| `recording-settings` | `start` |
| `Recordings` | `takes` |
| `Diagnostics…` | `diagnostics` |
| `Open logs folder` | `diagnostics` |
| `start-room` | `room` |

## Commands by area

| Area | Commands | What the browser needs |
| --- | --- | --- |
| Rooms | `host` `room` `join` `offline` `cancel_room` `manage` `lead` `react` `annotate` `preview` `pointer` `public_rooms` | Listening, reactions and requests to play: **done** (sans-IO `listen.rs`). Taking a deck: **done** (S3: the desktop's member run by `PolledRoom`, sockets on a Worker). Hosting a clock in a tab: not planned (see Hosting). |
| Decks and mixer | `control` `play_all` `stop_all` `mix_pair` `phones` `edit` `dual` `pad` `pads` `bank` `shown` `snapshot` `speakers` `deck_setting` `spectrum`, direct `transport_view` `waveform` `part_window` | wasm desk logic plus the engine's mixer in an AudioWorklet. `snapshot` and `transport_view` become messages from the worklet, as the listener's view is. The page connects the private headphone bus only after output selection. |
| Library | `library` `import` `drop_files` `prepare_local` `previews` `privacy` `playlist` `cues` `cover` `analysis` `cancel_grids` `native_resolve` `xml` `cancel_xml` `cancel_import`, direct `library_index` | Decoding (symphonia, already in the engine) and analysis in a Web Worker. Files through the File System Access API (`showDirectoryPicker`, Chromium) or `<input type=file>` elsewhere, re-granted each visit. Catalog and analysis cache in OPFS or IndexedDB instead of the profile folder. rekordbox and VirtualDJ/Serato imports read files the person picks; their database readers are platform-independent. |
| Clips, samples, cues | `clip_open` `clip_close` `clip_preview` `clip_at` `clip_stop` `clip_wave` `clip_save` `clip_copy` `sample_open` `sample_wave` `sample_edit` `sample_listen` `sample_stop` `cue_listen` `cue_stop` | wasm desk logic and the worklet. `clip_copy` uses the Windows clipboard; the browser can copy a WAV blob with the async Clipboard API only where `ClipboardItem` accepts audio, so offer a download instead. |
| Recording and review | `start` `stop` `record_flag` `takes` `recordings` `review` `review_range` `listen` `seek` `moment` `export` `retry` `tracklist_sources` `tracklist_preview` `tracklist_save` `tracklist_copy` | Browser Record saves clean stereo master audio to IndexedDB with flags, playback, seeking and WAV download. Desktop replay commands and generated tracklists remain separate. |
| MIDI | `devices` `midi` `midi_ports` `midi_patch` `midi_check` `calibrate` `midi_options` `midi_view` `binding` | Web MIDI uses the shared FLX4/6/10 profiles and deck routing in a separate page-side WASM instance. The browser remembers each input's assignments locally. MIDI Learn remains desktop only. |
| Audio devices and video | `audio` `audio_devices` `desktop_cue` `desktop_cue_level` `asio_drivers` `asio_inspect` `local_audio` `headset` `headset_state` `obs`, direct `headset_pixels` `stage_shown` | The page supports authorized stereo sinks or separate pairs. ASIO, line inputs, OpenVR and OBS need the desktop. |
| Accounts and services | `beatport` `selecta` `selecta_apply` `selecta_download` `selecta_send` `selecta_vault` `vrdex` `vrdex_picture` `vrdex_sets` | Desktop account commands stay on Windows. A browser build with the [Vault worker](README.md#optional-browser-vault) uses its own approval and transfer controls for the DJ’s personal music. A separately approved read-only browser visit to a computer works without Vault or permanent pairing. |
| Stems | `stems` `stem_cache`, direct `part_window` | Blocked. The desktop runs ONNX Runtime natively. The browser would need onnxruntime-web on WebGPU, a large model download per visit and storage for results. |
| App shell | `updates` `discord_activity` `usage_settings` `usage_set` `features` `feature_set` `build` `privacy_page` `repository_page` `log` `diagnostics` `display` `pick_native`, direct `caption` | About Selecta shows the version and links to release notes and GitHub. The site updates itself. Diagnostics are available on Windows. |

## Parity table

The earlier report's table was not committed, so this one is rebuilt from the code on this branch. "Planned slice" refers to the next section.

| Feature | Desktop | Browser now | Planned slice |
| --- | --- | --- | --- |
| Listen to a room (code or public list) | Yes | Yes, as a listener, through the relay | Done |
| Join gap on a long set | Last 20 s, then the exact mix from a worker | Joins at "now": 1.1 s join, 0.9 s rejoin on a 229 s set. A DJ gets the exact mix behind it | Done |
| Audience, reactions, request to play | Yes | Yes, with the desktop's rules and name field | Done |
| Accepted as a DJ | Takes a free deck | Becomes the desk in the same page and takes a free deck | Done (S3) |
| Join a room as a DJ by code or public list | Yes | Yes, through the desktop's B2B dialog | Done (S3) |
| Decks, mixer, FX | Yes | Yes, with local and room tracks | Done (S1) |
| Key lock, beat sync, loops, beat jump pads | Yes | Yes | Done (S1) |
| Hot cues and memory cues | Yes | Yes | Done (S2) |
| Sampler pads | Yes | Yes, with local source files | Done |
| Shared playlists | Publish and browse | Browse, preview and load as an admitted DJ | Desktop publishes |
| Double countdown and Dual | Yes | Yes | Done |
| Own music: folders, analysis, library | Yes | Yes: WAV, FLAC, MP3 | Done (S2) |
| rekordbox, VirtualDJ, Serato, M3U import | Yes | No | Later (picked files only) |
| Record, replay review, export, tracklists | Yes | Local audio, flags, playback, WAV download. No replay events or tracklist. | Partial |
| Headphone cue on a second output | Yes | Two authorized sinks or four output channels | Device dependent |
| MIDI controllers | Yes | FLX4, FLX6 and FLX10 via Web MIDI | Supported controls use the desk's existing commands. |
| MIDI Learn | Yes | No | Custom mappings remain desktop only. |
| Host a room | Yes | No: "Start a room needs Selecta for Windows" | Not planned (see Hosting) |
| Stems | Instant and Studio | Instant with Solo and Part EQ | Studio needs the desktop worker |
| ASIO, line and mic inputs, OBS, VR headset | Yes | No | Not planned |
| Beatport account and downloads | Yes | No | Not planned |
| Updates, window chrome | Yes | Not needed | N/A |

## Order of work

Each slice ends in something a person can try on the website.

1. **S1, a desk with the demo crate (done).** Move the platform-independent desk into a crate (below). Build it for wasm with the engine's mixer in an AudioWorklet, the desk on the worklet's side of the message port as the listener is, and a `web/src/tauri.ts` shim that answers `invoke("request", …)` and the five direct commands. Generate the demo crate in the browser (`engine::demo`). Alias `@tauri-apps/api/core` to the shim in a second Vite entry and hide desktop-only panels with the existing feature flags. *Try it:* open the site, choose **Practice**, play and mix the two demo tracks with the real deck UI.
2. **S2, your own music (done).** See the S2 section. *Try it:* import a music folder or drop files, mix your tracks; reload and find the library still there.
3. **S3, take a deck in a room (done).** A sans-IO DJ client (`client.rs` the way `listen.rs` is) driven by the page's WebSockets, with the desk's `Session` on top. Supplying your own track means decoding it in the browser and serving its pages. *Try it:* ask to play from the website, be accepted, take the free deck and play a track from your folder.
4. **S4, record and review (1 to 2 weeks).** *Try it:* record a set, review it, download the WAV and tracklist.
5. **S5, controllers and headphones (2 to 3 weeks).** Built-in Web MIDI ports are available. A separate cue output still needs browser audio routing. *Try it:* plug in a DDJ-FLX4 in Chrome and cue in headphones.

## Crate restructuring

Goal: desk logic compiles for both targets; the desktop build and its tests do not change behaviour.

Status after S3: `selecta-desk` has the pieces practice and rooms need (see the S1 to S3 sections). Still in `src-tauri`: the parts of the catalogue about other libraries, folder scanning on disk and M3U lists, preload, cuts and clips (the sampler), starting `SelectaClock.exe`, the tracklist and recording glue (S4). The plan below stands for them.

- **New crate `selecta-desk`** (workspace member) with `Desk::command`, the catalog, folders, grids, cuts, preferences, preload, session, tracklist and clips. It depends on `selecta-engine` and `selecta-room`, never on Tauri, `cpal`, `midir`, `rfd`, `ort` or `windows-*`.
- **One platform trait**, filled by `src-tauri` and by `web/wasm`: storage (profile directory or OPFS), audio output and devices, MIDI ports, file pickers, clipboard, open-in-browser, and a job runner. Beatport, rekordbox connection, OBS, headset, ASIO and stems stay in `src-tauri` behind the same command names, so `Desk::command` forwards them there.
- **No threads in the shared crate.** Today the desk spawns preload, analysis and room threads and shares `Mutex<Live>` with the audio callback. The shared crate takes a job runner (threads on the desktop, Web Workers in the browser) and talks to the mixer through a queue, which is what the listener already does. `parking_lot` and `crossbeam-channel` work single-threaded on wasm.
- **Room client as sans-IO**, extending what `listen.rs` did for listeners. The desktop keeps its threads by driving the same state machine from them.
- **Order the move so each step builds both targets**: first the job runner and storage trait inside `src-tauri`, then move files one module at a time with their tests, keeping `npm run check` green after each.

## Known blockers and risks

- **Threads and shared memory.** Running the desk in a Worker and the mixer in the AudioWorklet with shared memory needs `SharedArrayBuffer`, which needs cross-origin isolation: `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp` on every response. The site has no third-party resources, so its `_headers` can set both; the relay is reached by WebSocket and fetch, which COEP allows with CORS. Without isolation, everything that touches the mix runs in the worklet and talks by messages, as the listener does. S1 does this and measures it (above); isolation is not needed yet.
- **Decoders.** The engine decodes with symphonia (MP3, AAC, ALAC, FLAC, WAV, Ogg) and `opus-decoder`, all pure Rust, and already compiles for wasm. WebCodecs would be faster but resamples differently from the desktop. Large files must be decoded in a Worker, never on the audio thread, and transferred, not copied.
- **Time-stretch and key lock in wasm.** Measured in S1 with SIMD on: two decks with key lock at 2.4% of the audio callback on average, 34% in the worst quantum (see above). Without SIMD the worst quantum was 71%. Four decks are not measured.
- **Memory.** Decoded audio is 23 MB per stereo minute at 32-bit float. The tab keeps only what its decks hold (S2, above); wasm memory never shrinks, so a session's high-water mark stays allocated (529 MB after two decks of real-length tracks).
- **Storage and file access.** File System Access is Chromium-only; Firefox and Safari can only take picked files each visit. OPFS quota varies by browser.
- **Latency and output.** An AudioWorklet renders 128 frames at a time; Windows browsers add tens of milliseconds of output latency. Fine for listening, noticeable for scratching. One output device per context; the headphone cue needs a second context that drifts.
- **Stems.** ONNX Runtime is native. Treat stems as desktop-only.
- **Browser support.** Chromium first. Firefox lacks File System Access and `setSinkId` by default. Safari is untested and lacks Web MIDI.

## Size

Honestly, three to five months for one engineer who knows the codebase, for S1 to S5. S1 alone is the riskiest month: it settles the threading model. The move is about 5,700 lines of desk code into the shared crate, plus about 2,000 to 3,000 new lines for the platform trait, the web shim and the worklet host, and about 1,500 for the sans-IO DJ client. Stems, hosting, ASIO, OBS, the headset and Beatport are not in that estimate.
