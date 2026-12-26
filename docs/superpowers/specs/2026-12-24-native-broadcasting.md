# Streaming without OBS

Date: 2026-12-24. Status: proposal, nothing built.

## Summary

1. **Plausible, and without bundling an encoder. Not yet shown to work.** WebView2 can encode H.264 on the GPU straight from the Stage canvas (WebCodecs), Windows can encode the AAC audio, and Rust publishes both over RTMP. No codec is shipped, so installer growth should be small (estimated under 1 MB, not measured). Two things can kill it and are tested first, in a two-day throwaway spike: whether a page nobody is looking at keeps 30 frames a second, and whether VRChat's player accepts what the browser encodes.
2. **Recommendation: keep OBS as the default and add a built-in simple path** that does one job: the Stage picture plus the master mix to one RTMP address. Real sets decide later whether it becomes the default.
3. **Rejected:** an ffmpeg helper process (82 to 180 MB, or our own ffmpeg build to maintain, plus LGPL duties), GStreamer, calling Media Foundation video encoders directly, and WHIP (no VRChat streaming service was found that ingests it). ffmpeg as sender only (the browser still encodes the picture) is the agreed fallback if the built-in sender or the 192 kbit/s audio fails.
4. **Stage 1 is small. Its value is modest and it does not remove OBS:** a stream readout (live time, bitrate, dropped frames, reconnecting) and a Go live button in Selecta for the OBS that is already connected. The readout is the useful half; the same block is reused by the built-in path later.
5. **Known costs of the built-in path:** audio tops out at 192 kbit/s AAC-LC (a Windows encoder limit); the stream ends if Selecta exits (OBS today survives a Selecta restart); a microphone only reaches the stream in Solo, because Selecta's mic is disconnected in rooms (`docs/manual.md:361`); there is no local video recording to play back before a show (`docs/Show-check.md:15` relies on OBS for that); the main window's browser arguments must change to keep an unseen page drawing; and background frame pacing and VRChat player compatibility are measured, not assumed.

## Terms

- **Ingest**: the address a streaming service accepts a stream on. **RTMP**: the usual ingest protocol, over TCP port 1935.
- **AVPro**: the video player component VRChat worlds use for live streams.
- **RTSPT**: RTSP over TCP, the low-latency playback address VRChat PC players use.
- **WebCodecs**: a browser API that hands frames to the browser's video encoder. **MFT**: a Media Foundation Transform, Windows' codec component.
- **FLV tag**: the packaging RTMP uses for one video or audio frame.
- **Keyframe**: a frame a player can start from. **CBR**: constant bitrate.
- **WHIP**: WebRTC ingest over HTTP. **Sidecar**: a helper program shipped beside the app and run as a child process.

## What exists today

Read in the repository on 2026-12-24 unless marked *inferred*.

### Audio out

- `src-tauri/src/desk/obs.rs:1-2` serves the master mix to one local reader over loopback HTTP. The response is an endless WAV: 32-bit float, stereo, 48 kHz (`obs.rs:69-75`). Port and a 32-hex-digit token persist in `obs-local.json` (`obs.rs:139-155`). Only loopback peers are accepted (`obs.rs:168-169`).
- The tap is `MasterSend` (`engine/src/take.rs:749-779`): post-master PCM in 10 ms packets (`BLOCK` = 480 frames at `RATE` = 48000, `engine/src/lib.rs:19,21`), sent with `try_send`. A stalled reader loses its own packet and a counter goes up; the mixer never waits.
- There is one tap slot: `Live.master_send: Option<MasterSend>` (`take.rs:786`), filled at `obs.rs:93`. Two readers at once are not possible today.
- `Link::follow` (`obs.rs:126-133`) moves the tap between Solo and room sessions without dropping audio.
- The worker loop ends when the `Live` object goes away (`obs.rs:167`). `docs/Performance.md:35` states the user-visible result: "Opening a recording stops the feed."
- OBS reads the feed with a Media Source (`ffmpeg_source`, `obs_control.rs:478`; steps in `docs/Performance.md:28-35`).

### Picture out

- `src-tauri/src/desk/stage.rs` is a hand-written loopback HTTP server. GET only (`stage.rs:82-121`), token in the path, loopback peers only (`stage.rs:411`), port and token in `stage-local.json` (`stage.rs:373-389`). Routes (`stage.rs:185-251`): the page, its assets, a server-sent-event stream of deck state every 33 ms (`TICK`, `stage.rs:22`; `events`, `stage.rs:308-347`), layouts, images, clips with byte ranges, waveforms, covers. At most 4 state readers and 24 connections (`stage.rs:20-21`).
- The page (`src/stage.ts`) draws one 2D canvas (`stage.ts:81`) at exactly the layout size: 1280 × 720 for ESRR, 1920 × 1080 for Orbit (`docs/Stage.md:43`). Clips are muted `<video>` elements drawn into it. Two helpers use WebGL 2 (`src/stage-matte.ts:7`, `src/stage-brand.ts:57`) and effects use `OffscreenCanvas` (`src/stage-effects.ts:57-71`).
- Painting is driven by `requestAnimationFrame` (`stage.ts:326-328`). The comment at `stage.ts:61` says OBS paces its Browser Source itself. A 30 fps frame gate already exists for embedded monitors (`frameGate`, `src/stage-delivery.ts:2-14`).
- OBS shows the page in a Browser Source at 30 fps (`browser_source`, `obs_control.rs:490-494`; manual steps in `docs/Stage.md:23-26`).
- The VJ workspace (`src/visuals.tsx`, `src/visual-layout.tsx`, `src/visual-show.ts`, `src/stage-live.ts`) changes what the page draws through the same event stream. Its Program monitor is the same page in an iframe (`src/stage-live-monitor.tsx`). *Inferred, with one known exception:* a second copy of the page shows the same Program picture, because all copies read the same state. The exception is the master spectrum, which "has one reader at a time" (`stage.rs:50-51`, read with a try-lock at `stage.rs:652-666`): two pages that both ask for `state?spectrum=1` may not get the same bands on the same tick, so bass-driven opacity and effects can differ between the Program monitor and a second copy. Spike row S2 checks it. A second copy also takes one of the 4 state-reader slots.
- The server is read-only by design: the module comment says "Read-only ... No control" (`stage.rs:1-3`) and `docs/Stage.md:28` tells users "The page only reads." Any route that accepts data changes that promise.
- `src-tauri/src/desk/stage/window.rs:109-150` captures Selecta's own window with WebView2 `CapturePreview` as JPEG, at most once per 60 ms (`window.rs:5`). That is about 16 fps of JPEG: fine for the Orbit laptop tile, not a route to 30 fps video.

### OBS control

- `src-tauri/src/desk/obs_control.rs` speaks OBS WebSocket v5 on loopback (`Connection`, `obs_control.rs:17-104`; actions at `obs_control.rs:309-421`). It creates and repairs sources and fetches a source screenshot. It never starts or stops streaming.
- The OBS password lives in Windows Credential Manager (`CredWriteW`, generic credential, target `Selecta/OBS/<hash of profile path>`, `obs_control.rs:110-168`).
- Panel: `src/obs-connect.tsx`, shown in Visuals (`src/visuals.tsx:1124`) and Settings (`src/panels.tsx:60`).

### App shell and packaging

- One Tauri window, created at `src-tauri/src/main.rs:401-423`. Its WebView2 arguments in a normal run include `--disable-renderer-backgrounding` and `--disable-background-timer-throttling` (`main.rs:411`). They do **not** include the two that stop Chromium treating a covered or off-screen window as hidden: `--disable-features=CalculateNativeWinOcclusion` and `--disable-backgrounding-occluded-windows`. Those are set only for isolated rehearsal runs (`main.rs:409`), which is evidence the project has already needed them to keep an unseen window drawing.
- Dependencies already present (`src-tauri/Cargo.toml`): `tungstenite` 0.28 (line 14), `webview2-com` 0.39.1 (line 47), `windows-sys` with `Win32_Security_Credentials` (line 48), `windows` 0.62.2 (line 49), `crossbeam-channel`, `sha2`, `base64`. No media encoder, no async runtime of our own.
- Installer: NSIS with solid zlib compression (`Scripts/Windows/Selecta.nsi:4`). The 0.7.12 installer is 188.8 MB (`outputs/v0.7.12/`, measured in review). The installed folder size of 230 MB is the author's figure and was not re-measured. Third-party runtimes are fetched by pinned hash and shipped with their licence files (`Scripts/stem-runtime.ps1`, `Scripts/package.ps1:27-53`).
- Selecta's own licence is all rights reserved (`LICENSE:1`). GPL components cannot be linked in.
- Development machines have ffmpeg 7.1.1 (`docs/BUILD.md:3`). It includes libx264, so it is a GPL build; it is not shipped.
- Feature flags live in `src-tauri/src/flags.rs:10-35`. `stage` is on in release and testing builds.
- The agent API can only press buttons that carry a `data-agent` attribute (`src/agent-app.ts:33,56`), and `obs_control` is not one of its routes (`src-tauri/src/desk/agent.rs:1672,1718`). A stream button without that attribute is out of an agent's reach.

### What a live set depends on today

Selecta, OBS, OBS's embedded browser, OBS's encoder settings, and two pasted loopback addresses. `docs/Show-check.md:7-8` is the pre-show check. `docs/Show-check.md:34` is the recovery path after a Selecta restart: OBS stays live and the operator restarts the feeds.

## Facts researched

Read on 2026-12-24 from the source named. "Recalled" means from memory and not re-read; treat it as a spike check.

### What VRChat plays

- Only the AVPro player plays live streams; the Unity player does not. A user may load one new URL every 5 seconds. (VRChat, [Video Players](https://creators.vrchat.com/worlds/udon/video-players/).)
- Hosts on VRChat's allowlist include `*.vrcdn.live`, `*.topaz.chat`, `*.twitch.tv` and `*.youtube.com`. Other hosts need each viewer to turn on Allow Untrusted URLs. ([Allowlist](https://creators.vrchat.com/worlds/udon/video-players/www-whitelist).)
- AVPro on Windows: HLS and MPEG-DASH supported on Windows 10 and later, RTSP "limited native support", RTMP only with third-party DirectShow filters. ([AVPro supported media](https://www.renderheads.com/content/docs/AVProVideo/articles/supportedmedia.html).) So RTMP is for sending, never for playback in a world.
- VRCDN gives two playback addresses: RTSP for PC ("lowest latency") and MPEG-TS for Quest and other standalone headsets, which also plays on PC. The world's player needs AVPro's "Use Low Latency" option. ([VRCDN Getting Started](https://wiki.vrcdn.live/en/stream/Getting-Started).) The PC address is written `rtspt://stream.vrcdn.live/live/<name>` in VRChat. ([VRCDN Troubleshooting](https://wiki.vrcdn.live/en/stream/troubleshooting).)

### What the services ingest

- **VRCDN:** RTMP at `rtmp://ingest.vrcdn.live/live` (OBS [services.json](https://github.com/obsproject/obs-studio/blob/master/plugins/rtmp-services/data/services.json)) plus nine regional addresses, all plain `rtmp://` ([ingest list](https://wiki.vrcdn.live/en/stream/stream-ingests)). SRT "if available on your plan". H.264 video, recommended 3,500 kbit/s. The limit is 6,000 kbit/s with some "wiggle room" ([Network Rules](https://wiki.vrcdn.live/en/stream/NetworkRules)) and it counts **video and audio together**: "VRCDN bitrate limits include both video and audio bandwidth combined" ([Troubleshooting](https://wiki.vrcdn.live/en/stream/troubleshooting)). A stream over the limit is halted after a 5-minute warning ([Bitrate](https://wiki.vrcdn.live/en/stream/bitrate), author's reading). Keyframe every 1 second "is required". Sample config: CBR, High profile, 0 B-frames, 48 kHz audio. With software encoding, "DO NOT use the zerolatency tune. AVPro does not appear to handle this correctly in some cases." Named supported encoders are NVENC, AMD and x264. *Not confirmed in review:* that a paid tier is required (the FAQ mentions linking a Patreon membership), the 5-minute halt, the nine regional addresses and the encoder list. The wiki pages render with scripts and could only be read through search snippets; the ingest address, 1-second keyframe and 6,000 limit also appear in OBS's service list.
- **TopazChat:** RTMP in at `rtmp://topaz.chat/live`, RTSPT out. Secondary sources only (search snippets); not checked against TopazChat's own pages.
- **Twitch:** RTMP, keyframe 2 seconds, 6,000 kbit/s video (OBS services.json). **YouTube:** RTMPS in OBS's list.
- **WHIP:** OBS 30 and later can send it and Cloudflare Stream accepts it. No VRChat-oriented service was found that does. Secondary sources. Checked in review: OBS's service list today has only RTMP(S) and HLS entries, none for WHIP.

### Encoding from a Rust/Tauri app on Windows

- **WebCodecs in Chromium on Windows** encodes H.264 with GPU encoders. From Chrome 158 on Windows 11 24H2 it uses Direct3D 12 video encoding; otherwise, and on AMD and Qualcomm GPUs, Media Foundation encoders from the GPU driver. Without a hardware encoder it falls back to software unless told `prefer-hardware`. ([Chrome blog](https://developer.chrome.com/blog/d3d12-video-encoding).) The Direct3D 12 path covers Intel (11th generation on) and NVIDIA (up to the RTX 5090) with current drivers. *Inferred:* WebView2 159 behaves like Chrome 159 here; the spike confirms it with `VideoEncoder.isConfigSupported`. Consequence: on current Windows 11 with a recent NVIDIA card, the encoder Selecta would use is a code path that is one browser release old.
- Browser vendors hold the licences for the H.264 encoders WebCodecs uses. ([MDN codec selection](https://developer.mozilla.org/en-US/docs/Web/API/WebCodecs_API/Codec_selection).)
- **Windows AAC encoder MFT:** AAC-LC only, 16-bit PCM in, 44.1 or 48 kHz, stereo bitrates 96, 128, 160 and 192 kbit/s and nothing higher, raw AAC frames of 1,024 samples. In Windows since 7. ([Microsoft](https://learn.microsoft.com/en-us/windows/win32/medfound/aac-encoder).) Chromium's WebCodecs AAC encoder wraps the same component, and Windows N editions lack it. ([Chromium change](https://chromium.googlesource.com/chromium/src/+/705e9082e97f3ad583223a17a09a0fb865238851).)
- **Windows H.264 encoder MFT:** software, Baseline/Main/High, CBR, in Windows since 7. ([Microsoft](https://learn.microsoft.com/en-us/windows/win32/medfound/h-264-video-encoder).)
- **ffmpeg:** LGPL 2.1 or later by default; `--enable-gpl` makes the build GPL, and libx264 is GPL only. ([ffmpeg LICENSE](https://ffmpeg.org/doxygen/8.0/md_LICENSE.html).) Prebuilt LGPL Windows builds are 81.7 MB (shared) and 170.6 MB (static) zipped (BtbN FFmpeg-Builds release assets, read from the GitHub API). The local ffmpeg lists `h264_nvenc`, `h264_amf`, `h264_qsv`, `h264_mf`, `aac` and `aac_mf`, so an LGPL build can still reach GPU encoders. *Recalled:* those wrappers are LGPL.
- **RTMP in Rust:** `rml_rtmp` 0.8.0, MIT, last released 2023-04-29, 370,000 downloads (crates.io). `ClientSession` has `request_connection`, `request_publishing`, `publish_metadata`, `publish_video_data` and `publish_audio_data`, and leaves socket I/O to the caller ([docs.rs](https://docs.rs/rml_rtmp/0.8.0/rml_rtmp/sessions/struct.ClientSession.html)). *Recalled:* it also has a `Handshake` type. It depends on `rml_amf0`, `byteorder`, `bytes`, `thiserror` 1, `rand` 0.8, `hmac` 0.10 and `sha2` 0.9 (crates.io, read in review). The repository uses `hmac` 0.12 and a newer `sha2`, so the crate brings a second, older copy of both into the build.
- **OBS WebSocket v5:** `StartStream`, `StopStream`, and `GetStreamStatus` returning `outputActive`, `outputReconnecting`, `outputDuration`, `outputCongestion`, `outputBytes`, `outputSkippedFrames`, `outputTotalFrames`. ([protocol.md](https://github.com/obsproject/obs-websocket/blob/master/docs/generated/protocol.md).)

### Frames out of a WebView2 page

- `new VideoFrame(canvas)` reads the canvas itself, not the window. *Inferred:* the window can be any size or off screen, and the frame can stay on the GPU on its way to a hardware encoder.
- `requestAnimationFrame` pauses in hidden pages (MDN, via search). WebView2's host sets visibility with `ICoreWebView2Controller::put_IsVisible`; Microsoft's sample hides and suspends the view when the window is minimised ([reference](https://learn.microsoft.com/en-us/microsoft-edge/webview2/reference/win32/icorewebview2controller)). No Microsoft page read states how a hidden WebView2 paces timers or video. This is the main unknown.
- *Recalled:* Chromium pauses muted, video-only `<video>` playback in hidden pages. Stage clips are exactly that.
- *Recalled:* all WebView2 instances sharing a user data folder must be created with identical browser arguments; a mismatch makes the second one fail to start. A second window does not inherit them: it must be given the same string as `main.rs:411`. So any argument the broadcast window needs is also applied to the main window.
- *Inferred from Chromium behaviour, not read:* with native occlusion tracking on (the normal-run default, see "App shell"), a window that is fully covered or fully off screen is reported to its page as hidden. If so, the "visible but off screen" window in decision 3 only works after the two occlusion arguments are added for every run.

### Licences and patents

Not legal advice.

- H.264: Via LA charges $0 for the first 100,000 encoder or decoder units a year, then $0.20 each. ([Via LA AVC](https://www.via-la.com/licensing-programs/avc-h-264/), re-read in review: $0.10 above 5,000,000 units.) The author's note that Via LA restructured streaming fees in 2026 came from press coverage and is not on that page; it does not bear on this design either way.
- A path that uses the encoders in WebView2, the GPU driver and Windows ships no codec in Selecta's installer.
- An ffmpeg sidecar ships an AAC encoder and codec wrappers under LGPL: include the licence text, state the build configuration, offer the source, and let users replace the binary. AAC patent terms for a shipped encoder were not checked.

## Design

### Decision 1: is this worth doing?

**Yes, as a narrow second path. OBS stays.**

The case for it: Selecta already owns the whole picture (Stage and the VJ workspace) and the whole sound (the master). For a VRChat set OBS adds no content. It only encodes and sends, and it costs an install, a second browser engine, two pasted addresses, a password, and a class of faults that live outside Selecta ("OBS scene wrong", "desktop audio doubled", "browser source asleep").

The case against replacing OBS: OBS encodes well on every GPU, reconnects, survives a Selecta restart, records, and composes cameras and overlays. People who use those keep needing it.

So the built-in path covers one job and refuses the rest. "Everything software" starts when the built-in path grows scenes, overlays or a second destination; the scope section draws that line.

### Decision 2: architecture

Three realistic options.

| | A. WebCodecs + Rust RTMP | B. ffmpeg sidecar | C. OBS stays the encoder, Selecta drives it |
| --- | --- | --- | --- |
| How | A second, off-screen copy of the Stage page encodes its canvas with WebCodecs and sends H.264 to Rust over a loopback WebSocket. Rust encodes AAC with the Windows MFT and publishes both with `rml_rtmp`. | Selecta runs `ffmpeg.exe`, pipes raw frames and PCM in, ffmpeg encodes and sends. | Today's path plus `StartStream` / `GetStreamStatus`. |
| Picture quality | GPU encoder, CBR, High profile. Fewer tuning controls than OBS. *To measure.* | Same GPU encoders through ffmpeg, more controls. No x264 in an LGPL build. | Best: NVENC presets, x264. |
| Audio quality | AAC-LC at 192 kbit/s maximum. | AAC up to 320 kbit/s with ffmpeg's own encoder. | AAC up to 320 kbit/s. |
| Added latency | About one frame (33 ms) to encode plus a send queue. Service and player dominate. *To measure.* | Same, plus a pipe. | Baseline. |
| CPU/GPU beside the engine | One extra page renderer and one GPU encode session. No OBS, no second browser engine. Frames stay on the GPU. *Inferred: at or below C.* | The same renderer, plus reading back 1920 × 1080 × 4 bytes × 30 = 249 MB/s from the GPU and piping it, plus a process. Highest. | OBS, its browser, its compositor, one encode session. |
| Failure modes in a set | Stream ends if Selecta exits. Page renderer crash loses picture until it is recreated; audio keeps going. Depends on background pacing in WebView2. | Stream ends if Selecta exits. Child process can die or hang; pipe back-pressure must never reach the engine. | Survives a Selecta restart. Two programs to keep healthy; faults outside Selecta's view. |
| Installer | Small: no codec shipped. Estimated under 1 MB, not measured. | +82 MB (prebuilt shared), or about 10 MB with our own minimal ffmpeg build, which we then maintain and patch. | 0. |
| Licence | Nothing shipped: encoders come from WebView2, the GPU driver and Windows. | LGPL duties; third-party notices; AAC patent position unchecked. | None. |
| Effort | L | L, plus owning an ffmpeg build | S |

**Recommendation: C now (stage 1), then A if the spike passes.** The fallback is B2 below, only if A fails on something ffmpeg would fix.

Rejected:

- **B as first choice.** It pays 82 MB or a build pipeline, a licence burden and a 249 MB/s readback to gain a muxer and 320 kbit/s audio.
- **B2: the page encodes the picture, ffmpeg does the rest** (AAC, packaging, RTMP, reconnect). This is the strongest alternative and it is not weak. It deletes the three riskiest pieces of A that are ours to write: the unsafe Media Foundation wrapper, the hand-built FLV tags and the dependency on an RTMP crate last released in 2023. It lifts audio to 320 kbit/s, and it gets RTMPS and SRT for free, which ends the "stream key in clear text" limit in decision 7. It needs no frame readback. It loses on three counts: 82 MB added to a 189 MB installer (or our own trimmed ffmpeg build, a few MB, which we then patch for security fixes), LGPL duties and an unchecked AAC patent position for a shipped encoder, and a second process to supervise during a set. A still wins **if** 192 kbit/s passes S10 and the built-in sender works against a real ingest, because then B2 buys nothing a listener can hear. If either fails, switch to B2 rather than hand-writing more. The spike below is built on the development ffmpeg, so it measures B2 as a side effect.
- **GStreamer.** A runtime well over 100 MB (*recalled*) and a plugin licence matrix, for the same encoders.
- **Media Foundation video encoders called from Rust.** Needs raw frames out of the webview first, which is B's readback problem, plus a large unsafe COM surface. WebCodecs already wraps the same encoders.
- **WebRTC / WHIP from the page.** No native code at all, but no VRChat service found ingests it, audio would be Opus, and WebRTC lowers resolution under congestion, which would break packed UV layouts.
- **Embedding OBS's library.** GPL, and it is OBS.
- **Capturing the window** (`CapturePreview`, or Windows Graphics Capture). 16 fps JPEG, or a visible window that must stay unobstructed.

### Decision 3: where the frames come from

**A second Tauri window that loads the existing Stage page with `?live=<venue>&broadcast=1`.** It is the same page OBS loads today, so it shows the same Program picture and needs no new renderer.

- In broadcast mode the page paints on a 30 Hz timer through the existing `frameGate`, not `requestAnimationFrame`, then calls `new VideoFrame(canvas, {timestamp})` and `encoder.encode(frame, {keyFrame})`. `keyFrame` is true when at least 1.000 s of timestamps has passed since the last keyframe, not every 30th call: a skipped tick must not stretch the interval past the 1 second VRCDN requires.
- If `encoder.encodeQueueSize` is above 2, skip the frame and count it. A slow encoder must drop, not build delay.
- Colour: the canvas is sRGB and the encoder converts to 4:2:0. Which matrix and range it writes, and whether the stream says so, is not ours to set. Orbit's packed layout carries a reserved DMX strip and tile edges where a wrong matrix or range shows as wrong colours in the world. Spike rows S5 and S6 compare against the OBS path.
- Encoder config: `codec` `avc1.64001f` (720p) or `avc1.640028` (1080p), the layout's `width` and `height`, `framerate: 30`, `bitrate`, `bitrateMode: "constant"`, `avc: {format: "avc"}`, `hardwareAcceleration: "prefer-hardware"`, with no software retry (decision 9). *Recalled from the WebCodecs spec; the spike checks each field with `isConfigSupported`.* `latencyMode` is chosen by the spike (S5, S6): VRCDN's `zerolatency` warning is about x264, and whether a GPU encoder's `"realtime"` mode trips the same player fault is unknown.
- The `avc` format gives length-prefixed frames and a decoder configuration record, which are what FLV video tags carry. No bitstream rewriting in Rust.
- **Window: created visible, without decorations, off screen, not in the taskbar, never focused.** A hidden window is tried in the spike; off screen is the default because of the recalled Chromium behaviours above. If neither paces correctly, stop: see S1.
- **This needs a change to the main window.** The broadcast window must be created with exactly the main window's browser arguments, and an off-screen window is expected to count as hidden unless `CalculateNativeWinOcclusion` is disabled and `--disable-backgrounding-occluded-windows` is set. Today only rehearsal runs set those (`main.rs:409`). Making them the normal arguments means the main Selecta window also keeps drawing while covered, for every user, streaming or not. S3 measures that cost with the stream off. If it is not acceptable, the alternative is to restart Selecta into "streaming arguments" when the Selecta option is chosen; that is worse to use and is not planned unless S3 forces it.
- If the window or its renderer dies, Rust recreates it and the next keyframe resumes the picture.

Rejected: encoding from the visible Program monitor (ties the stream to which view is open); `canvas.captureStream()` + `MediaRecorder` (WebM or fragmented MP4 output that Rust would have to demux, and no keyframe control); `captureStream()` + `MediaStreamTrackProcessor` (an extra hop to get the same `VideoFrame`).

### Decision 4: where audio is encoded

**In Rust, with the Windows AAC encoder MFT at 192 kbit/s, fed from the existing master tap.**

- The audio path never passes through a webview. If the page stalls or crashes, sound continues.
- Convert the tap's float samples to 16-bit by clamping and rounding (no dither: the AAC encoder's own noise is far above 16-bit rounding noise), feed 1,024-frame blocks, set a time and duration on every input sample (the Microsoft page says a zero duration crashes the encoder).
- Needs one more feature on the `windows` crate that is already a dependency (`Win32_Media_MediaFoundation`). No new crate.

Rejected: WebCodecs `AudioEncoder` in the page. It is the same Windows encoder with the same 192 kbit/s cap, reached by sending PCM into a webview and compressed audio back out.

The 192 kbit/s cap is the one real quality cost of path A. Spike row S10 decides it by listening.

### Decision 5: transport, muxing and timing

**`rml_rtmp` for the RTMP session, one std thread that owns the socket, FLV tags built by hand (about 30 lines).**

- Page to Rust: a WebSocket on the Stage server, new route `/<token>/broadcast`. `stage.rs` reads the request itself, so answer the upgrade by hand with `tungstenite::handshake::derive_accept_key` and wrap the stream with `WebSocket::from_raw_socket` (*recalled API; check against tungstenite 0.28*). One socket at a time, loopback only. The page's CSP is `connect-src 'self'` (`stage.rs:39`); *recalled:* Chromium lets `'self'` cover `ws:` on the same host and port. Spike check.
- **The route needs its own secret, not the Stage token.** The Stage token is saved in `stage-local.json` and pasted into OBS, and this is the first route on that server that accepts data (see "Picture out"). Rust makes a random value each time it creates the broadcast window, passes it in that window's address, keeps it in memory only, and refuses `/broadcast` without it. The route exists only while a stream is starting or live. `docs/Stage.md:28` ("The page only reads") is reworded in the same change.
- Message format, binary: 1 byte kind (0 = decoder config, 1 = keyframe, 2 = delta frame), 8 bytes little-endian timestamp in microseconds, then the payload.
- **Clock: the audio sample count is the stream clock.** Audio timestamp = frames encoded × 1000 / 48000 ms. A video frame is stamped on arrival with the audio clock: samples received from the tap so far, plus the time elapsed since the last 10 ms tap packet, never earlier than the previous video stamp. Without that last term every video stamp would snap to a 10 or 21 ms step, which is visible judder on a 33 ms frame. There is one clock, so sound and picture cannot drift apart; what remains is arrival jitter from encode and socket time, which S7 measures. If S7 shows judder, stamp by frame number from an arrival anchor and re-anchor when the two differ by more than 100 ms.
- **Back-pressure never reaches the engine or the page.** The send queue holds 2 seconds. When it is full, drop video up to the next keyframe and count the frames. If a socket write blocks for 5 seconds, close and reconnect.
- **Reconnect** after 1, 2, 5, then every 5 seconds until End stream. Each reconnect resends the sequence headers and starts on a keyframe.
- **No silent stop.** While no `Live` object exists (a recording is open), send digital silence and keep the connection. Today's OBS feed stops there (`obs.rs:167`); a public stream must not.
- The tap handoff in `obs.rs:126-133` moves into a small shared type used by both the OBS feed and the broadcast, so room joins keep working. One tap slot stays: the OBS audio feed and the built-in stream are mutually exclusive, and each says so when the other is running.

Open, decided in stage 3 with the spike's evidence: `rml_rtmp` or a hand-written publish-only client. The crate saves about 400 lines for a frozen protocol, but it is unmaintained since 2023 and adds seven crates including old second copies of `hmac` and `sha2`. Use the crate first; if it misbehaves against a real ingest, do not patch it: go to B2.

Rejected: RTMPS in the first version (VRCDN's ingest list is plain `rtmp://`; TLS adds a client stack for no first-destination gain); a second listener port for the WebSocket (the page's CSP only allows its own origin).

### Decision 6: destination and settings

**One destination. Two presets: VRCDN (`rtmp://ingest.vrcdn.live/live`) and Custom RTMP (any `rtmp://host/app`).**

| Setting | Value | Why |
| --- | --- | --- |
| Picture | The venue's layout size: 1280 × 720 or 1920 × 1080 | Packed UV layouts must not be scaled. |
| Frame rate | 30 fps | Matches the Stage tick and today's Browser Source. |
| Video bitrate | 3,500 kbit/s at 720p, 5,000 kbit/s at 1080p; one menu: 2,500 / 3,500 / 5,000 | VRCDN recommends 3,500. Its 6,000 limit counts audio too: 5,000 + 192 leaves about 800 for encoder overshoot. |
| Keyframe | Every 1.000 s of stream time | VRCDN requires 1 second. Twitch asks for 2; 1 also satisfies it. |
| B-frames | None | VRCDN sample config. |
| Audio | AAC-LC, 48 kHz, stereo, 192 kbit/s | Windows encoder maximum. |

No other encoder controls. Someone who needs them needs OBS.

### Decision 7: the stream key

**Windows Credential Manager, same code as the OBS password** (`obs_control.rs:110-168`), target `Selecta/Broadcast/<hash of profile path>`. Give the existing module a label parameter; do not copy it.

- The key goes from a password field to Rust once. Rust never returns it. The panel shows "Key saved" and a Forget button.
- The broadcast page never sees the key or the server address. It only encodes.
- The key is never logged, never in diagnostics, never in usage analytics, never in the agent API.
- Honest limit: plain RTMP sends the key unencrypted to the service. OBS does the same with these addresses today. Say so once in the docs.

### Decision 8: controls and what the readout claims

One block, "Stream", in the existing OBS panel (`src/obs-connect.tsx`), so it appears in Visuals and Settings without a new place to look.

```text
Stream     Send with  (•) OBS  ( ) Selecta
           Service    VRCDN ▾        Key saved  [Forget]
           Bitrate    3,500 kbit/s ▾
           [ Go live ]

Live 0:42:10 · 3.4 Mbit/s · 0 dropped          [ End stream ]
Reconnecting, 5 s …                            [ End stream ]
Stopped: the service refused the key.
```

- **Go live** is one click, and the line above it says what will go out. With OBS that is the scene OBS has on Program right now (`GetCurrentProgramScene`), for example "OBS will send: Main". Selecta cannot see OBS's picture, and without this the button could put a camera or desktop scene on a venue's screens. With the built-in path it names the service and layout. **End stream** asks once ("End the stream?"), because an accidental end empties a venue's screens.
- Neither button carries a `data-agent` attribute, so the agent API's click route cannot press them.
- OBS refusals need their own text. The shared error today ends "Check the active scene collection" (`obs_control.rs:100-104`), which is wrong for a refused `StartStream`. Say "OBS could not start the stream. Check Settings > Stream in OBS."
- Never call `GetStreamServiceSettings`: its reply contains the stream key.
- **Bitrate** is bytes actually written to the socket over the last 2 seconds. **Dropped** is frames the page did not produce on time plus frames discarded from the send queue.
- **Confidence monitor** is the existing Program monitor. One line under it: "Shows what Selecta sends. It cannot confirm what viewers see." A decode-what-we-sent monitor is out of scope; the service's own preview page is the real check.
- With "Send with OBS", the same button and readout drive OBS (stage 1).
- Going live is a human action in this version. The agent API cannot start or end a stream. Stream status in the agent's Watch state is not planned until someone asks for it.

### Decision 9: when encoding is not available

Check `isConfigSupported` when the Selecta option is chosen, not at Go live.

- No hardware H.264 encoder: the Selecta option is unavailable. "No GPU video encoder found. Send with OBS." A software fallback is not built: it is the configuration VRCDN warns about, it competes with the audio engine for CPU, and OBS already covers it.
- No AAC encoder (Windows N without the Media Feature Pack): "This Windows edition has no audio encoder. Install the Media Feature Pack, or send with OBS."

## Spike: what to measure before building A

Time box: 2 working days, on a throwaway branch that is never merged. Runs on a high-end PC first, then on a laptop.

**The spike does not build the sender.** Two days cannot cover a Media Foundation wrapper, FLV tags and an RTMP session, and none of them is in doubt in the way S1 and S6 are. The spike writes only the page side (`broadcast=1`, timer paint, `VideoEncoder` with `avc: {format: "annexb"}`), the `/broadcast` WebSocket, and a few lines of Rust that pipe the H.264 bytes into the **development** ffmpeg already on the machine. That ffmpeg copies the video untouched, reads the sound from the existing `master.wav` address, encodes it with `-c:a aac_mf -b:a 192k` (the same Windows encoder decision 4 uses, so S10 is a fair test), and sends FLV over RTMP. ffmpeg is a bench tool here and is not shipped. Sync measured this way (S7) is ffmpeg's, not ours; it is re-measured in stage 3.

**Order: S1, S2, then S6.** They are the rows that can end the project, and S1 and S2 need no network. Stop at the first hard fail.

Local target: `ffmpeg -listen 1 -f flv -i rtmp://127.0.0.1:19350/live/spike -c copy spike.mkv`, inspected with `ffprobe`. Load: Orbit at 1920 × 1080 with two clip zones, one mask and two effects driven by Bass, eight decks loaded and four playing.

| # | Question | Pass | Fail means |
| --- | --- | --- | --- |
| S1 | Does the broadcast page keep 30 fps in the background for 30 minutes, with Selecta's main window minimised, then covered, then with VRChat focused and full screen? | At least 53,820 of 54,000 frames (99.67%). No gap over 250 ms. At most 5 gaps over 100 ms. Tested hidden and off screen; either passing is enough. Record which browser arguments each needed: today's (`main.rs:411`) or with the two occlusion arguments from `main.rs:409` added. | Path A is dead. Keep stage 1 as the answer. |
| S2 | Is it the same picture, and does it keep moving? | No muted clip frozen longer than 500 ms. With the Program monitor open at the same time, a Bass-driven layer in the broadcast page and in the monitor moves together (screen-record both, compare by eye), and neither loses its spectrum. | Clips frozen: same as S1. Spectrum differs: fix the tap sharing before stage 3; not a stop. |
| S3 | What does it cost beside the engine? | Engine underruns: 0. Master tap `missed`: 0. Added CPU at most 3% of total on the high-end PC and at most 10% on the laptop. Total CPU and GPU no higher than the OBS path under the same load. Separately, with no stream: the main window covered by another window for 10 minutes, with and without the occlusion arguments, CPU and GPU recorded. | Not a win over OBS. Stop unless the gap is small and explained. If the occlusion arguments cost every user a measurable idle load, that needs a decision before stage 3. |
| S4 | Does the GPU encoder hold the bitrate? | Video plus audio. At 3,500 kbit/s video: 10-second average within ±10%; 95% of 1-second windows at or under 4,400 kbit/s total. At 5,000 kbit/s video: no 5-second window over 6,000 kbit/s total. | VRCDN would flag it. Try the other `bitrateMode` / `latencyMode`; if still failing, drop the 5,000 choice or stop. |
| S5 | Is the bitstream what services ask for? | H.264 Main or High, 4:2:0, no B-frames, no keyframe gap over 1.000 s; AAC-LC, 48 kHz, stereo, 192 kbit/s. `ffprobe` colour fields recorded for this stream and for an OBS stream of the same picture. | Adjust config once; otherwise stop. |
| S6 | Does VRChat play it? | Through a private VRCDN key: picture and sound correct for 30 minutes on PC with the RTSPT address and with the MPEG-TS address. In Orbit with ADVANCED UV on, every tile lands where it does through OBS, and a colour-bar test layout looks the same through both paths (side-by-side screenshots). End-to-end delay, measured with VRCDN's clock page, no more than 0.5 s above the OBS path on the same key. | The compatibility risk VRCDN warns about is real. Stop. B2 does not help here: the picture encoder is the same. |
| S7 | Do sound and picture stay together? | Offset within ±60 ms at the start and after 60 minutes. | Fix the stamping rule once; otherwise stop. |
| S8 | Does it recover? | Network adapter off for 10 s: sending again within 5 s of its return, engine unaffected. Broadcast renderer killed in Task Manager: picture back within 5 s, connection kept. | Fix; these are ours to get right. |
| S9 | Which machines can encode? | `isConfigSupported` true with `prefer-hardware` on both PCs. Record the GPU, driver and WebView2 version of each. | A PC without it uses OBS (decision 9). If the laptop fails, say so plainly: the built-in path is then a feature for high-end PCs. |
| S10 | Is 192 kbit/s AAC-LC good enough for a DJ stream? | A DJ listens to a recording of a set made through the spike, against the same passage at the usual OBS audio bitrate. | Path A's sender is not good enough. Go to B2 for 320 kbit/s, or keep OBS. |

Go: S1 to S6 and S10 pass on the high-end PC, and S8's renderer-kill half passes. S7 and S8's network half are measured again on the real sender in stage 3, where they are ours to get right. Anything else: stop after stage 1 and write down which row failed.

## Staged plan

### Stage 1: Go live through OBS (S)

A stream readout and a Go live / End stream button in Selecta for the OBS that is already connected. Ships in the normal build under the existing `stage` flag. It needs no new dependency, no service, no key and no deploy.

What it is worth, plainly: OBS already has a Start Streaming button, so the button saves one window switch. The readout is the real gain: "Reconnecting" and dropped frames become visible in the app the DJ is looking at. The button works only on the PC that runs OBS, and it deepens the OBS integration rather than removing it. If only half is wanted, ship the readout.

- `src-tauri/src/desk/obs_control.rs`: three actions in `obs_control` (the `match` at `obs_control.rs:317`): `goLive` calls `StartStream`, `endStream` calls `StopStream`, `stream` returns the `GetStreamStatus` fields plus the Program scene name from `GetCurrentProgramScene`. Rust keeps the previous `outputBytes` and time and returns bitrate in kbit/s, so the panel does no arithmetic. Own error text for a refused start (decision 8).
- `src/obs-connect.tsx`: the Stream block from decision 8 without the "Send with" choice, with the "OBS will send: <scene>" line and no `data-agent` on the buttons. Poll `stream` in the existing 2.5-second refresh (`obs-connect.tsx:85-108`) and every second while live.
- Existing behaviour to keep in mind: while OBS is streaming, **Add to OBS / repair** refuses to change a source (`idle`, `obs_control.rs:251-261`). That is correct; the panel should not offer repair as a fix while live.
- `docs/Stage.md`, `docs/Show-check.md`: two sentences each.
- Verified by: unit tests against the existing fake `Obs` in `obs_control.rs` (start, stop, status, bitrate from two samples, scene name, OBS refusing because no service is set; the fake panics on unknown requests, so it gains four arms); one manual run with a disposable OBS profile streaming to a local `ffmpeg -listen 1` target. No public stream.

### Stage 2: the spike (S, 2 days, thrown away)

The "Spike" section above, on a branch that is never merged. No flag, no panel, no key storage, no new crate.

- `src/stage-broadcast.ts`, called from `src/stage.ts` when `broadcast=1`: timer-driven paint, `VideoEncoder`, WebSocket send.
- `src-tauri/src/desk/stage.rs`: the `/broadcast` WebSocket route.
- `src-tauri/src/main.rs`: create the broadcast window; try today's browser arguments, then with the two occlusion arguments.
- A few lines that pipe the received H.264 into the development ffmpeg, started with a typed RTMP address.
- Verified by: the S table, results written to a new `docs/Broadcast-Evidence.md` in the style of `docs/Rooms-Evidence.md`. That file is the only thing kept.
- S6 and S10 need a person: a private stream key, VRChat and a listening test. S1 to S5 do not.

### Stage 3: built-in stream, first version (L)

Only if the spike says go. New flag `broadcast` in `src-tauri/src/flags.rs` (release off, testing on) and its row in `docs/Feature-flags.md`.

- The page side and the route from the spike, rewritten properly: `avc` format, the per-run secret from decision 5, the keyframe-by-time and queue rules from decision 3.
- New `src-tauri/src/desk/broadcast.rs`: AAC MFT wrapper, FLV tags, `rml_rtmp` session, sender thread, counters, reconnect schedule, queue limits, silence while no `Live`, window recreation, shared tap handoff with `obs.rs`. `src-tauri/Cargo.toml`: add `rml_rtmp`, `bytes`, and the `Win32_Media_MediaFoundation` feature. `Scripts/notices.mjs` picks up the new crates.
- `src-tauri/src/main.rs`: the broadcast window, and the browser-argument change for every run if S1 showed it is needed.
- `src/obs-connect.tsx`: "Send with" choice, service preset, key field, bitrate menu, states and messages from decisions 8 and 9.
- `src-tauri/src/desk/obs_control.rs`: credential module takes a label; `broadcast.rs` uses it.
- `src-tauri/src/desk.rs`: `broadcast` request beside `obs` (`desk.rs:851`).
- `docs/Stage.md` gains "Stream without OBS" and loses "The page only reads" as written; `docs/Show-check.md` gains the built-in variant, including what replaces the local OBS recording check (the service's own preview); `docs/Privacy.md` notes where the key is kept and that plain RTMP sends it unencrypted.
- No usage analytics and no agent status in this version. Add them when there is a question they would answer.
- Verified by: unit tests for FLV tag bytes, the AAC wrapper (encode 1 second of a sine, decode with the development ffmpeg, compare length and level), the reconnect schedule, queue dropping to the next keyframe, silence substitution, `/broadcast` refused without the per-run secret, key never present in any response or log line (grep the diagnostics bundle in a test); S7 and S8 measured on this sender; a 60-minute rehearsal to a private VRCDN key with a network pull at minute 20 and a renderer kill at minute 40; `npm run check`.

### Stage 4: prove it and release it (M)

- Three real sets on the built-in path, with OBS installed and ready as the fallback. Switching to OBS mid-set is not seamless: End stream, start the OBS audio output (the two share the one master tap), Start Streaming in OBS, and the world's player reloads. Rehearse that switch once before the first real set. Record dropped frames, reconnects and anything viewers report in `docs/Broadcast-Evidence.md`.
- Fix what those sets find. Then turn `broadcast` on in release builds and remove the testing markers from the guides.
- Whether "Selecta" becomes the preselected choice for new profiles is decided after this stage.
- Verified by: the three evidence entries, and the release checklist in `docs/Feature-flags.md`.

Not planned, listed so they are not smuggled in: RTMPS, a second destination, going live from a room guest, recording video.

## Out of scope

The built-in path sends the Stage picture and the master mix to one address. It does not get:

- Scenes, overlays, cameras, window or screen capture, text, alerts, chat.
- More than one destination, or restreaming.
- Recording video to a file.
- Twitch, YouTube or VRCDN account sign-in, titles, categories, schedules.
- Encoder controls beyond the bitrate menu; HEVC, AV1; SRT, WHIP, RTMPS.
- Resolutions other than the layout's own, or 60 fps.
- Extra audio sources. What is in the master is what is sent. In Solo that can include Selecta's own mic. In a room it cannot: live inputs are disconnected before joining (`docs/manual.md:361`), so a DJ who talks to the crowd through an OBS mic source during a room set keeps needing OBS.
- A software (CPU) video encoder.
- Usage analytics for streaming, and stream status in the agent API.
- Starting a stream from the agent API or from another PC.

Each of these is a reason to use OBS, and the OBS path stays for them.

## Risks

- **Background pacing in WebView2** (S1, S2). The whole design rests on a page that nobody is looking at producing 30 frames a second. Measured first; no workaround is assumed.
- **AVPro compatibility of browser-encoded H.264** (S6). VRCDN names NVENC, AMD and x264 as supported and warns about low-latency tunes. On NVIDIA cards the browser uses the same NVENC hardware, but through settings we do not control.
- **Browser arguments are shared.** Keeping an unseen page drawing is expected to need the two occlusion arguments on every Selecta window, for every user (decision 3). S3 measures the idle cost.
- **The second copy may not be the same picture.** One master spectrum reader at a time (S2).
- **Colour.** The browser picks the matrix and range, OBS lets the user pick. A mismatch shows in Orbit's packed layout (S5, S6).
- **WebView2 updates itself.** This is not hypothetical: the encoder path on NVIDIA cards changed in the previous browser release (Direct3D 12, Chrome 158). An Edge update can change encoder behaviour between sets. The pre-show check must include 30 seconds of the service's preview, and stream status must make a silent encoder failure visible within 2 seconds.
- **One process.** If Selecta exits, the stream ends and world players may need a resync. With OBS the stream holds a frozen picture and silence. The music stops in both cases.
- **Audio ceiling of 192 kbit/s** (S10).
- **GPU contention with VRChat** on the same card while in VR. The encode block is separate hardware on NVIDIA, but page rendering shares the 3D queue. Covered by S1 with VRChat running; laptops with one small GPU are the likely failures.
- **Bitrate overshoot** from a GPU encoder (S4) can get a VRCDN stream halted.
- **`rml_rtmp` is unmaintained since 2023** and brings old copies of `hmac` and `sha2`. RTMP is frozen and the crate is MIT. If it fails against a real ingest the fallback is B2, not a patch.
- **Stream key in clear text.** Plain RTMP sends it unencrypted on every connect and reconnect, including on hotel or venue Wi-Fi. OBS has the same exposure with the same address. B2 would remove it (RTMPS); path A as planned does not.
- **Local injection.** `/broadcast` accepts frames that go to a public stream. It is guarded by a per-run secret held in memory (decision 5), not by the Stage token that is saved on disk and pasted into OBS. What remains is a program that can read Selecta's memory, which can already do worse.
- **Scope creep.** The first request after shipping will be an overlay or a second destination. The answer is in "Out of scope".
