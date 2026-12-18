# Browser parity plan

What it would take for the website to do what Selecta for Windows does. Nothing here is started. The listener (milestone 1) and room interaction (milestone 2) are done; see `README.md`.

## The claim, checked

An earlier survey said the desktop UI (`src/`) reaches the backend only through `@tauri-apps/api/core` `invoke`, in about 90 commands across 8 files, so a Vite alias in `web/` could swap that import for a wasm "desk", and the work is a port of the platform-independent half of `src-tauri/src/desk*` (about 6,800 lines).

Checked on this branch (2026-12-18):

- **One import, eight files: true.** `@tauri-apps/api/core` is the only Tauri import in `src/`. It appears in `api.ts`, `motion.ts`, `rekordbox.ts`, `stem-wave.ts`, `tempo-test.ts`, `caption.tsx`, `headset.tsx` and `waves.tsx`. No events, window or plugin APIs. An alias in `web/vite.config.ts` can replace it.
- **Command count: more than 90.** Almost everything goes through one Tauri command, `request`, with a `cmd` field (`api.ts` `send`), dispatched in `Desk::command` (`src-tauri/src/desk.rs`). It has 116 arms, 17 of them `qa_*` test hooks, so 99 user commands. `main.rs` intercepts 5 more (`log`, `clip_copy`, `pick_native`, `diagnostics`, `display`), and 6 commands are separate Tauri commands for binary or hot paths (`caption`, `headset_pixels`, `transport_view`, `library_index`, `waveform`, `part_window`). About 110 entry points in all, used from 49 UI files (82 with the in-app test scripts) through `send` and `issue`.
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
| `library` | desk | The demo crate, generated in the browser with the desktop's IDs and rows. |
| `control` | desk | `Core::control` from the shared crate: load, play, cue, nudge, jump, loop, tempo, sync, key lock, trim, EQ, faders, crossfader, master, FX. |
| `phones` | desk | `Core::phones`. One stereo output, so the cue mix is not heard separately. |
| `shown` | desk | `Core::shown`. |
| `deck_setting` | desk | Deck preferences, saved in IndexedDB. |
| `edit` | desk | `Core::regrid` and `edited`: grid and cue edits on a demo track, saved in IndexedDB. |
| `bank` | desk | `Core::bank`. |
| `pad` | desk | `Core::pad`: beat jump, loop, FX, keyboard and key pads. Hot cue and sampler pads say they are not available yet. |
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
| `privacy_page` | page | Opens the privacy page in a new tab. |
| `caption` | page | Direct command. A tab has no window: the window buttons are hidden and dragging the title bar does nothing. |
| `import` | later | Your own music is not available in the browser yet. Practice with the demo crate. |
| `drop_files` | later | Your own music is not available in the browser yet. Practice with the demo crate. |
| `prepare_local` | later | Your own music is not available in the browser yet. Practice with the demo crate. |
| `previews` | later | Your own music is not available in the browser yet. Practice with the demo crate. |
| `privacy` | later | Your own music is not available in the browser yet. Practice with the demo crate. |
| `playlist` | later | Your own music is not available in the browser yet. Practice with the demo crate. |
| `cover` | later | Your own music is not available in the browser yet. Practice with the demo crate. |
| `analysis` | later | Your own music is not available in the browser yet. Practice with the demo crate. |
| `cancel_grids` | later | Your own music is not available in the browser yet. Practice with the demo crate. |
| `native_resolve` | later | Your own music is not available in the browser yet. Practice with the demo crate. |
| `xml` | later | Your own music is not available in the browser yet. Practice with the demo crate. |
| `cancel_xml` | later | Your own music is not available in the browser yet. Practice with the demo crate. |
| `cancel_import` | later | Your own music is not available in the browser yet. Practice with the demo crate. |
| `pick_native` | later | Your own music is not available in the browser yet. Practice with the demo crate. |
| `library_index` | later | Your own music is not available in the browser yet. Practice with the demo crate. |
| `cues` | later | Hot cues and saved cue lists are not available in the browser yet. |
| `pads` | later | Changing beat jump sizes is not available in the browser yet. |
| `link` | later | Saved deck pairs are not available in the browser yet. |
| `recall` | later | Saved deck pairs are not available in the browser yet. |
| `dual` | later | Four-deck dual control is not available in the browser yet. |
| `clip_open` | later | Samples and clips are not available in the browser yet. |
| `clip_close` | later | Samples and clips are not available in the browser yet. |
| `clip_preview` | later | Samples and clips are not available in the browser yet. |
| `clip_stop` | later | Samples and clips are not available in the browser yet. |
| `clip_wave` | later | Samples and clips are not available in the browser yet. |
| `clip_save` | later | Samples and clips are not available in the browser yet. |
| `clip_copy` | later | Samples and clips are not available in the browser yet. |
| `sample_open` | later | Samples and clips are not available in the browser yet. |
| `sample_wave` | later | Samples and clips are not available in the browser yet. |
| `sample_edit` | later | Samples and clips are not available in the browser yet. |
| `sample_listen` | later | Samples and clips are not available in the browser yet. |
| `sample_stop` | later | Samples and clips are not available in the browser yet. |
| `cue_listen` | later | Cue previews need a second output. Not available in the browser yet. |
| `cue_stop` | later | Cue previews need a second output. Not available in the browser yet. |
| `start` | later | Recording is not available in the browser yet. |
| `stop` | later | Recording is not available in the browser yet. |
| `record_flag` | later | Recording is not available in the browser yet. |
| `takes` | later | Recording is not available in the browser yet. |
| `review` | later | Recording is not available in the browser yet. |
| `listen` | later | Recording is not available in the browser yet. |
| `seek` | later | Recording is not available in the browser yet. |
| `moment` | later | Recording is not available in the browser yet. |
| `export` | later | Recording is not available in the browser yet. |
| `retry` | later | Recording is not available in the browser yet. |
| `tracklist_sources` | later | Recording is not available in the browser yet. |
| `tracklist_preview` | later | Recording is not available in the browser yet. |
| `tracklist_save` | later | Recording is not available in the browser yet. |
| `tracklist_copy` | later | Recording is not available in the browser yet. |
| `room` | later | Playing in a room from the browser is not available yet. Listen to rooms from the home page. |
| `join` | later | Playing in a room from the browser is not available yet. Listen to rooms from the home page. |
| `offline` | later | Playing in a room from the browser is not available yet. Listen to rooms from the home page. |
| `cancel_room` | later | Playing in a room from the browser is not available yet. Listen to rooms from the home page. |
| `manage` | later | Playing in a room from the browser is not available yet. Listen to rooms from the home page. |
| `lead` | later | Playing in a room from the browser is not available yet. Listen to rooms from the home page. |
| `react` | later | Playing in a room from the browser is not available yet. Listen to rooms from the home page. |
| `preview` | later | Playing in a room from the browser is not available yet. Listen to rooms from the home page. |
| `pointer` | later | Playing in a room from the browser is not available yet. Listen to rooms from the home page. |
| `public_rooms` | later | Playing in a room from the browser is not available yet. Listen to rooms from the home page. |
| `devices` | later | Controllers are not available in the browser yet. |
| `midi` | later | Controllers are not available in the browser yet. |
| `midi_ports` | later | Controllers are not available in the browser yet. |
| `midi_patch` | later | Controllers are not available in the browser yet. |
| `midi_check` | later | Controllers are not available in the browser yet. |
| `calibrate` | later | Controllers are not available in the browser yet. |
| `midi_options` | later | Controllers are not available in the browser yet. |
| `binding` | later | Controllers are not available in the browser yet. |
| `diagnostics` | later | Diagnostics are not available in the browser yet. |
| `host` | never | Hosting a room's clock in a tab is not planned: a background tab is throttled. Needs Selecta for Windows. |
| `audio` | never | Audio devices, ASIO and line inputs: the browser has one output. Needs Selecta for Windows. |
| `asio_drivers` | never | Audio devices, ASIO and line inputs: the browser has one output. Needs Selecta for Windows. |
| `asio_inspect` | never | Audio devices, ASIO and line inputs: the browser has one output. Needs Selecta for Windows. |
| `local_audio` | never | Audio devices, ASIO and line inputs: the browser has one output. Needs Selecta for Windows. |
| `headset` | never | The VR headset display. Needs Selecta for Windows. |
| `headset_state` | never | The VR headset display. Needs Selecta for Windows. |
| `headset_pixels` | never | The VR headset display. Needs Selecta for Windows. |
| `obs` | never | OBS. Needs Selecta for Windows. |
| `beatport` | never | Beatport, Selecta and VRDex accounts. Needs Selecta for Windows. |
| `selecta` | never | Beatport, Selecta and VRDex accounts. Needs Selecta for Windows. |
| `selecta_apply` | never | Beatport, Selecta and VRDex accounts. Needs Selecta for Windows. |
| `selecta_download` | never | Beatport, Selecta and VRDex accounts. Needs Selecta for Windows. |
| `vrdex` | never | Beatport, Selecta and VRDex accounts. Needs Selecta for Windows. |
| `vrdex_picture` | never | Beatport, Selecta and VRDex accounts. Needs Selecta for Windows. |
| `vrdex_sets` | never | Beatport, Selecta and VRDex accounts. Needs Selecta for Windows. |
| `stems` | never | Stems. Needs Selecta for Windows. |
| `updates` | never | The website updates itself. |
| `usage_settings` | never | The website collects no usage data. |
| `usage_set` | never | The website collects no usage data. |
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

## Commands by area

| Area | Commands | What the browser needs |
| --- | --- | --- |
| Rooms | `host` `room` `join` `offline` `cancel_room` `manage` `lead` `react` `preview` `pointer` `public_rooms` | Listening, reactions and requests to play: **done** (sans-IO `listen.rs` in an AudioWorklet). Taking a deck: the DJ client (`room/src/stage/client.rs`, threads and blocking sockets) as a sans-IO state machine like `listen.rs`, so the page owns the WebSockets. Hosting a clock in a tab: not planned (a background tab is throttled; the clock must not stall). |
| Decks and mixer | `control` `phones` `edit` `link` `recall` `dual` `pad` `pads` `bank` `shown` `snapshot` `speakers` `deck_setting` `spectrum`, direct `transport_view` `waveform` `part_window` | wasm desk logic plus the engine's mixer in an AudioWorklet. `snapshot` and `transport_view` become messages from the worklet, as the listener's view is. `phones` needs a second output: `AudioContext.setSinkId` (Chromium only) and a second context, which drifts from the first. |
| Library | `library` `import` `drop_files` `prepare_local` `previews` `privacy` `playlist` `cues` `cover` `analysis` `cancel_grids` `native_resolve` `xml` `cancel_xml` `cancel_import`, direct `library_index` | Decoding (symphonia, already in the engine) and analysis in a Web Worker. Files through the File System Access API (`showDirectoryPicker`, Chromium) or `<input type=file>` elsewhere, re-granted each visit. Catalog and analysis cache in OPFS or IndexedDB instead of the profile folder. rekordbox and VirtualDJ/Serato imports read files the person picks; their database readers are platform-independent. |
| Clips, samples, cues | `clip_open` `clip_close` `clip_preview` `clip_stop` `clip_wave` `clip_save` `clip_copy` `sample_open` `sample_wave` `sample_edit` `sample_listen` `sample_stop` `cue_listen` `cue_stop` | wasm desk logic and the worklet. `clip_copy` uses the Windows clipboard; the browser can copy a WAV blob with the async Clipboard API only where `ClipboardItem` accepts audio, so offer a download instead. |
| Recording and review | `start` `stop` `record_flag` `takes` `review` `listen` `seek` `moment` `export` `retry` `tracklist_sources` `tracklist_preview` `tracklist_save` `tracklist_copy` | Recorder writes to OPFS from a Worker; exports become downloads. Replay review is engine code. |
| MIDI | `devices` `midi` `midi_ports` `midi_patch` `midi_check` `calibrate` `midi_options` `midi_view` `binding` | Web MIDI (Chromium, Firefox with a prompt; not Safari) behind the same port interface `midir` fills on the desktop. The FLX4/6/10 mappings and MIDI Learn are platform-independent. |
| Audio devices and video | `audio` `asio_drivers` `asio_inspect` `local_audio` `headset` `headset_state` `obs`, direct `headset_pixels` | Not planned. ASIO, line inputs, OpenVR and OBS need the desktop. The browser has one output device per context and the system default input. |
| Accounts and services | `beatport` `selecta` `selecta_apply` `selecta_download` `vrdex` `vrdex_picture` `vrdex_sets` | Not planned in the browser for now. Beatport sign-in and downloads need a server for OAuth and CORS; VRDex and Selecta services would need their own CORS rules. |
| Stems | `stems`, direct `part_window` | Blocked. The desktop runs ONNX Runtime natively. The browser would need onnxruntime-web on WebGPU, a large model download per visit and storage for results. |
| App shell | `updates` `usage_settings` `usage_set` `features` `feature_set` `build` `privacy_page` `log` `diagnostics` `display` `pick_native`, direct `caption` | Mostly drop: the site updates itself and has no window chrome. `features` and `build` come from the wasm build. Diagnostics become an in-page report. |

## Parity table

The earlier report's table was not committed, so this one is rebuilt from the code on this branch. "Planned slice" refers to the next section.

| Feature | Desktop | Browser now | Planned slice |
| --- | --- | --- | --- |
| Listen to a room (code or public list) | Yes | Yes, as a listener, through the relay | Done |
| Join gap on a long set | Replays the set on a worker | Joins at "now": 1.1 s join, 0.9 s rejoin on a 229 s set | Done |
| Audience, reactions, request to play | Yes | Yes, with the desktop's rules and name field | Done |
| Accepted as a DJ | Takes a free deck | Told to use Windows | S3 |
| Play two or four decks, mixer, FX | Yes | No | S1 |
| Key lock, beat sync, loops, hot cues, pads | Yes | No | S1 |
| Own music: folders, analysis, library | Yes | No | S2 |
| rekordbox, VirtualDJ, Serato, M3U import | Yes | No | S2 (picked files only) |
| Record, replay review, export, tracklists | Yes | No | S4 |
| Headphone cue on a second output | Yes | No | S5 (Chromium only) |
| MIDI controllers, MIDI Learn | Yes | No | S5 (Web MIDI) |
| Host a room | Yes | No | Not planned |
| Stems | Yes | No | Blocked |
| ASIO, line and mic inputs, OBS, VR headset | Yes | No | Not planned |
| Beatport account and downloads | Yes | No | Not planned |
| Updates, window chrome | Yes | Not needed | — |

## Order of work

Each slice ends in something a person can try on the website.

1. **S1, a desk with the demo crate (3 to 4 weeks).** Move the platform-independent desk into a crate (below). Build it for wasm with the engine's mixer in an AudioWorklet, the desk on the worklet's side of the message port as the listener is, and a `web/desk.ts` shim that answers `invoke("request", …)` and the five direct commands. Generate the demo crate in the browser (`engine::demo`). Alias `@tauri-apps/api/core` to the shim in a second Vite entry and hide desktop-only panels with the existing feature flags. *Try it:* open the site, choose **Practice**, play and mix the two demo tracks with the real deck UI.
2. **S2, your own music (3 to 4 weeks).** Folder access, decoding and analysis in a Worker, catalog and analysis cache in OPFS, file re-grant on each visit. *Try it:* pick a music folder, wait for analysis, mix your tracks; reload and find the library still there.
3. **S3, take a deck in a room (4 to 6 weeks).** A sans-IO DJ client (`client.rs` the way `listen.rs` is) driven by the page's WebSockets, with the desk's `Session` on top. Supplying your own track means decoding it in the browser and serving its pages. *Try it:* ask to play from the website, be accepted, take the free deck and play a track from your folder.
4. **S4, record and review (1 to 2 weeks).** *Try it:* record a set, review it, download the WAV and tracklist.
5. **S5, controllers and headphones (2 to 3 weeks).** Web MIDI ports behind the MIDI layer, a second output with `setSinkId`. *Try it:* plug in a DDJ-FLX4 in Chrome and cue in headphones.

## Crate restructuring

Goal: desk logic compiles for both targets; the desktop build and its tests do not change behaviour.

- **New crate `selecta-desk`** (workspace member) with `Desk::command`, the catalog, folders, grids, cuts, preferences, preload, session, tracklist and clips. It depends on `selecta-engine` and `selecta-room`, never on Tauri, `cpal`, `midir`, `rfd`, `ort` or `windows-*`.
- **One platform trait**, filled by `src-tauri` and by `web/wasm`: storage (profile directory or OPFS), audio output and devices, MIDI ports, file pickers, clipboard, open-in-browser, and a job runner. Beatport, rekordbox connection, OBS, headset, ASIO and stems stay in `src-tauri` behind the same command names, so `Desk::command` forwards them there.
- **No threads in the shared crate.** Today the desk spawns preload, analysis and room threads and shares `Mutex<Live>` with the audio callback. The shared crate takes a job runner (threads on the desktop, Web Workers in the browser) and talks to the mixer through a queue, which is what the listener already does. `parking_lot` and `crossbeam-channel` work single-threaded on wasm.
- **Room client as sans-IO**, extending what `listen.rs` did for listeners. The desktop keeps its threads by driving the same state machine from them.
- **Order the move so each step builds both targets**: first the job runner and storage trait inside `src-tauri`, then move files one module at a time with their tests, keeping `npm run check` green after each.

## Known blockers and risks

- **Threads and shared memory.** Running the desk in a Worker and the mixer in the AudioWorklet with shared memory needs `SharedArrayBuffer`, which needs cross-origin isolation: `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp` on every response. The site has no third-party resources, so its `_headers` can set both; the relay is reached by WebSocket and fetch, which COEP allows with CORS. Without isolation, everything that touches the mix runs in the worklet and talks by messages, as the listener does. S1 can start that way.
- **Decoders.** The engine decodes with symphonia (MP3, AAC, ALAC, FLAC, WAV, Ogg) and `opus-decoder`, all pure Rust, and already compiles for wasm. WebCodecs would be faster but resamples differently from the desktop. Large files must be decoded in a Worker, never on the audio thread, and transferred, not copied.
- **Time-stretch and key lock in wasm.** Measured: the listener's wasm mixer replayed a 229 s two-deck set in 3.3 s inside the audio callback, about 70 times real time, with the demo tracks at normal speed. Key lock and four decks are not measured. `rustfft` is built with its SSE feature, which does nothing on wasm; enable its `wasm_simd` feature and `+simd128` before measuring.
- **Memory.** Decoded audio is 23 MB per stereo minute at 32-bit float. Four six-minute decks and a few previews fit in wasm32's 4 GB, but a large library's analysis cannot all stay in memory.
- **Storage and file access.** File System Access is Chromium-only; Firefox and Safari can only take picked files each visit. OPFS quota varies by browser.
- **Latency and output.** An AudioWorklet renders 128 frames at a time; Windows browsers add tens of milliseconds of output latency. Fine for listening, noticeable for scratching. One output device per context; the headphone cue needs a second context that drifts.
- **Stems.** ONNX Runtime is native. Treat stems as desktop-only.
- **Browser support.** Chromium first. Firefox lacks File System Access and `setSinkId` by default. Safari is untested and lacks Web MIDI.

## Size

Honestly, three to five months for one engineer who knows the codebase, for S1 to S5. S1 alone is the riskiest month: it settles the threading model. The move is about 5,700 lines of desk code into the shared crate, plus about 2,000 to 3,000 new lines for the platform trait, the web shim and the worklet host, and about 1,500 for the sans-IO DJ client. Stems, hosting, ASIO, OBS, the headset and Beatport are not in that estimate.
