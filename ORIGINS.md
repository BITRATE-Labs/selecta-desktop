# What is in this folder

Selecta is a Windows DJ app. The design, words, icon, waveforms, tone generator, DDJ-FLX10 profile, MIDI Learn implementation, replay format and test scenarios were created for this project. The icon is drawn in Scripts/mark.mjs. The deck graphics use CSS and the Canvas API with fonts supplied by Windows. No third-party DJ designs, mappings or sample packs were used.

## Beatport and local files

The desktop uses original Rust and React code. At the user’s request, we compared the sign-in sequence and public request formats of [BeatportDL](https://github.com/unspok3n/beatportdl) at `878d3f6` and Selecta’s Beatport package at `b1bb77a`. Both supply the same public web application identifier. This build supplies that identifier itself. No client secret, helper binary, source implementation, saved account or music from either project is bundled. Searches for provider documentation also surfaced other product names. No other player’s source, designs or screenshots were used.

[Beatport’s downloads guide](https://support.beatport.com/hc/en-us/articles/4412668129428-How-do-I-download-multiple-tracks-at-once) describes retrieving purchases. Optional sign-in uses the [Windows credential dialog](https://learn.microsoft.com/en-us/windows/win32/api/wincred/nf-wincred-creduipromptforcredentialsw), a fresh [WinHTTP session](https://learn.microsoft.com/en-us/windows/win32/winhttp/cookie-handling-in-winhttp) and, on request, [Windows protection for saved data](https://learn.microsoft.com/en-us/windows/win32/api/dpapi/nf-dpapi-cryptprotectdata). Configured browser clients retain [PKCE](https://www.rfc-editor.org/rfc/rfc7636.html). The offline tests use original tones, generated responses and local files. The public client identifier does not confer provider approval or download rights.

## Music and examples

*Glass Orchard*, *Daybreak Wire*, *Thread the Rain* and *Apricot Static* are original instrumentals synthesized by engine/src/demo.rs. **Selecta Lab** is a project label for generated audio. Kicks, breaks, noise, bass, pads, melody, delay and continuous pitched signals are synthesized directly. There are no third-party music samples, song files, stems or soundfonts. The example mixes the first two generated tracks. The crate and example are included for local use, practice and testing with a friend. No separate third-party music license is required for the included fixtures. User-imported music is never bundled.

The 20 additional tracks in **Practice sets** are 64-bar originals from `engine/src/bin/study-maker.rs` and `study-maker/voices.rs`. The artist aliases label these generated projects. The files alternate 44.1 and 48 kHz. The build uses the [FFmpeg command line and libvorbis encoder](https://ffmpeg.org/ffmpeg-codecs.html#libvorbis) in the [Gyan Windows essentials build](https://www.gyan.dev/ffmpeg/builds/) (7.1.1, GPL build) to create Ogg files. FFmpeg is a build tool and is absent from the player. The same practice terms apply to all 24 tracks.

The optional Windows setup uses [NSIS](https://nsis.sourceforge.io/License) 3.13 and its zlib compressor and per-user shell integration. NSIS source and zlib use the zlib/libpng license. The project supplies the installation script and product icon.

The software test captures in the separate Evidence folder use this same material. FFmpeg makes temporary test encodings and a client-area recording. Python drives the Windows test harness. FFmpeg and the test harness stay out of the player.

The local **LibraryReader.exe** contains our read-only bridge, [CPython](https://www.python.org/downloads/release/python-31210/) 3.12.10 (PSF license), [Pyrekordbox 0.4.4](https://pypi.org/project/pyrekordbox/0.4.4/) (MIT) and its dependencies, including [SQLCipher bindings](https://pypi.org/project/sqlcipher3-wheels/0.5.7/). [PyInstaller](https://pyinstaller.org/en/stable/license.html) packages it under its distribution exception. See **Notices/Reader licenses.txt** for every pinned distribution, source link and license text. The bridge uses the independent [database description](https://pyrekordbox.readthedocs.io/en/latest/formats/db6.html) with a disposable snapshot. The bounded first-beat reader uses the [PQTZ analysis format](https://pyrekordbox.readthedocs.io/en/latest/formats/anlz.html). The grid check compares it with the independent [analysis reader](https://pyrekordbox.readthedocs.io/en/latest/tutorial/anlz.html). No external music collection ships in this package.

The optional Selecta file reader follows the [Group service contract](https://github.com/BITRATE-Labs/selecta/pull/153). Test fixtures use synthetic member responses from the service team and original generated waveforms. They carry no member credentials or music from a personal account.

## Beat and level analysis

The Rust beatgrid and phrase detector is original code. For background on onset strength and tempo estimation see [Ellis on beat tracking](https://labrosa.ee.columbia.edu/~dpwe/pubs/Ellis06-beattrack.pdf). [Müller on novelty detection](https://www.audiolabs-erlangen.de/resources/MIR/FMP/C4/C4S4_NoveltySegmentation.html) explains how changes in neighboring sections can reveal boundaries. The generated study music has known beat and section positions. Library comparisons use aggregate timing results. No reference recordings or trained model ship with the detector.

The master limiter controls digital sample peaks. The [ITU audio measurement recommendation](https://www.itu.int/rec/R-REC-BS.1770-5-202311-I/en) and [EBU production guide](https://tech.ebu.ch/docs/tech/tech3343v4_1.pdf#page=43) describe true peaks and loudness. This build makes no claim of true-peak or loudness compliance.

## Key Lock and track parts

The stereo phase processing, onset detector, blending, fast split and waveform measurements are original Rust code. Design references include [Driedger and Müller’s review of musical time stretching](https://www.mdpi.com/2076-3417/6/2/57) and [Signalsmith’s explanation of phase and peak tracking](https://signalsmith-audio.co.uk/writing/2023/stretch-design/). FFTs use [RustFFT](https://github.com/ejmahler/RustFFT) under MIT or Apache 2.0.

Studio uses the [HTDemucs ONNX export by StemSplitio](https://huggingface.co/StemSplitio/htdemucs-onnx/tree/d54ed9eb60e258ea82131c6ee14578628816456a) of [Meta’s Demucs](https://github.com/facebookresearch/demucs) under MIT. The upstream file is `htdemucs_fp16weights.onnx`. Its SHA-256 is `d05c269d0178d2a72ad484b10b11dd370193fc923201c3b27a99f848745db70a`. The original notice is in `StemEngine/HTDemucs-LICENSE.txt`.

This copy ships a modified model, `htdemucs_fixed.onnx` (SHA-256 `2695ac0db46a069085d855d8422ebc4a17717089e1dbccf91181de76b68ab94d`). The build evaluates the fixed inverse-transform window normalization once and removes the redundant operations. All learned weights come from the upstream model. [ONNX 1.17](https://pypi.org/project/onnx/1.17.0/) (Apache 2.0), [NumPy](https://numpy.org/doc/stable/license.html) (BSD) and [Protocol Buffers](https://github.com/protocolbuffers/protobuf/blob/main/LICENSE) (BSD) are build tools only.

[Microsoft ONNX Runtime 1.24.4](https://github.com/microsoft/onnxruntime/releases/tag/v1.24.4) supplies the CPU runtime. Its MIT license and dependency notices ship as `StemEngine/LICENSE` and `StemEngine/ThirdPartyNotices.txt`. The Rust bindings and their license texts are included in Notices. Model inference runs locally. No output from a music service or third-party song is part of the practice material.

The OBS test uses [libobs and Media Source](https://github.com/obsproject/obs-studio/tree/32.0.4) from an independently installed OBS Studio. No OBS component is shipped. The player sends ordinary WAV over HTTP on loopback.

## Channel effects

At the user's request, the [manufacturer's performance manual, page 133](https://cdn.rekordbox.com/files/20221004201925/rekordbox6.6.5_manual_EN.pdf#page=133) was consulted for tempo ranges and the stopped endpoint only. The desktop adds ±12% and labels Wide as ±100%. The artwork check uses a geometric sleeve generated by [the local fixture](Tests/tempo-art.py) and a recording from the original crate.

The manufacturer's [DDJ-FLX10 hardware controls, page 2](https://downloads.support.alphatheta.com/software_info/dj-controllers/DDJ-FLX10/DDJ-FLX10_HardwareDiagram_rekordbox_E1.pdf#page=2) identify the COLOR knob and six Sound Color FX buttons. Selecta uses original Rust audio algorithms for those six choices. No controller firmware, audio samples, mappings or product graphics were imported. The sound and response curves are specific to this app. The initial hardware label reference predates the MIDI work.

The [AlphaTheta DDJ-FLX10 MIDI Message List E1](https://downloads.support.alphatheta.com/software_info/dj-controllers/DDJ-FLX10/DDJ-FLX10_MIDI_Message_List_E1.pdf) is the sole hardware message reference for the built-in profile. The document is copyright AlphaTheta Corporation, 2023. Its SHA-256 is `c6fbe89c909bdabed911d315a35fc6c00c5af45ec4dd66ef20f49e86e90ac26c`. The package contains original handling of the interface data, tests, an original sampler kit and original effects. It includes no vendor PDF, controller artwork, firmware or third-party mapping file. Manufacturer-site search results exposed unrelated mapping guide titles and a snippet from an application-specific setup diagram with audio labels. Those results were not opened or used. All port selection is based on the actual driver inventory. The manufacturer's [product description](https://www.pioneerdj.com/en/product/dj-controllers/ddj-flx10/black/overview/) identifies the three part categories. Their estimator, transport rules, gain curves and audio processing were written for this app.

## Library compatibility

The parser reads the published [Rekordbox collection XML format](https://cdn.rekordbox.com/files/20200410160904/xml_format_list.pdf). The [manufacturer’s export instructions](https://cdn.rekordbox.com/files/20260409151936/rekordbox7.214_manual_EN.pdf#page=246) describe how to create a file. The parser uses quick-xml and url. The test collection, names, tones, edits, playlists, hot cues and loops are all generated for these checks. No existing DJ database, application code, images, mappings or music are included. The link is optional and supports local files only. The two libraries remain independent.

The conversion in src/music.ts implements the key relationships on the [Camelot wheel](https://mixedinkey.com/camelot-wheel-/). Selecta uses the numerical key relationships and draws no chart from that site. Product names identify compatible formats and notation. The software is independent of their vendors.

## Decoding references

The audio path uses [Symphonia 0.5.5](https://docs.rs/crate/symphonia/0.5.5/features) and its ID3 metadata reader. The local AIFF reader respects declared sample counts and trailing tags. The Blackman-windowed sinc filters in engine/src/rate.rs are original Rust code. The loader and the output drivers share the coefficients and interpolation logic. The AAC timing reader follows [Apple's track edit information](https://developer.apple.com/documentation/quicktime-file-format/using_track_structures_to_represent_encode_delay_explictly). The Matroska tail reader uses [EBML element sizes](https://www.rfc-editor.org/rfc/rfc8794.html) and the [DiscardPadding definition](https://www.matroska.org/technical/elements.html#DiscardPadding).

[opus-decoder 0.1.1](https://docs.rs/crate/opus-decoder/0.1.1) provides Opus decoding in Rust under MIT or Apache-2.0. This build includes the Apache-2.0 text and the upstream [libopus notice](https://github.com/xiph/opus/blob/v1.5.2/COPYING) for the algorithm port. FFmpeg generated independent test encodings and reference decodes. No track, path or personal playlist from the library profile is distributed.

## Headset and display

The native Windows overlay uses the [OpenVR 2.18.4 release](https://github.com/ValveSoftware/openvr/releases/tag/v2.18.4) from Valve. The source includes the unmodified [header](https://github.com/ValveSoftware/openvr/blob/v2.18.4/headers/openvr.h), and [BSD 3-Clause license](https://github.com/ValveSoftware/openvr/blob/v2.18.4/LICENSE). The packaging script uses [Valve's Windows x64 runtime](https://github.com/ValveSoftware/openvr/tree/v2.18.4/bin/win64), verified by SHA-256. The runtime and its license travel together in **OpenVR**. The [overlay interface](https://github.com/ValveSoftware/openvr/wiki/IVROverlay_Overview) is called by an original C++ adapter. Windows supplies Direct3D 11 and GDI. SteamVR itself is separate.

Microsoft's [display guidance](https://learn.microsoft.com/en-us/windows-hardware/design/component-guidelines/display/) and [text scaling guidance](https://learn.microsoft.com/en-us/windows/apps/develop/input/text-scaling) informed the test matrix. Display scale and [TextScaleFactor](https://learn.microsoft.com/en-us/uwp/api/windows.ui.viewmanagement.uisettings.textscalefactor) are separate. The test cases are coverage choices, with no claim about the share of users choosing each one.

The optional analytics sender uses Windows WinHTTP and the documented [PostHog capture API](https://posthog.com/docs/api/capture). No analytics SDK or project token is bundled.

## Dependencies

[Windows graph and npm package versions](Notices/Libraries.json) gives the origin, resolved version and declared license of each library and build tool. [License and copyright texts](Notices/License%20texts.txt) includes Cargo dependencies and all npm libraries shipped to the webview. The extra source files under Scripts/Notices in the source distribution cover crates whose package archives omitted a license text. The upstream terms apply to those components.

- [Tauri 2](https://v2.tauri.app/distribute/windows-installer/) hosts the desktop. [React](https://react.dev/) and the Tauri JavaScript API run locally. The Windows machine supplies WebView2. There is no bundled browser installer.
- [CPAL](https://docs.rs/cpal/0.16.0/cpal/) opens WASAPI streams. The routing logic and queue are in src-tauri/src/audio.rs. Device handling was informed by [Microsoft Core Audio device events](https://learn.microsoft.com/en-us/windows/win32/coreaudio/device-events). The app requests [multimedia scheduling](https://learn.microsoft.com/en-us/windows/win32/procthread/multimedia-class-scheduler-service) for audio callbacks (Pro Audio) and the two short control and network loops (Playback) through the [Windows Avrt API](https://learn.microsoft.com/en-us/windows/win32/api/avrt/nf-avrt-avsetmmthreadcharacteristicsw) and [releases each task on that thread](https://learn.microsoft.com/en-us/windows/win32/api/avrt/nf-avrt-avrevertmmthreadcharacteristics). [midir](https://docs.rs/midir/0.10.4/midir/struct.MidiInputPort.html) supplies port identity, MIDI input and outgoing feedback. The FLX10 profile uses the manufacturer's E1 message numbers. MIDI Learn stores original user assignments per device.
- [maolan-asio 0.0.1](https://docs.rs/maolan-asio/0.0.1/maolan_asio/) provides the Rust Windows ASIO host under BSD-2-Clause. The user supplies a compatible driver. There is no driver or vendor SDK distribution. [RustFFT 6.4.1](https://docs.rs/rustfft/6.4.1/rustfft/) provides the Fourier transforms for local part estimation under MIT or Apache-2.0. No pretrained model or recorded vocal data is distributed.
- [Symphonia](https://docs.rs/symphonia/0.5.5/symphonia/) provides decoding and tags. Hound writes WAV files. The unmodified MPL 2.0 components are available in source form at the corresponding source URLs in Libraries.json. That file includes the exact versioned crate archives. The MPL 2.0 text is included with the notices.
- Tungstenite provides WebSocket framing. RustCrypto supplies the authenticated cipher and file hashing. The invitation, timing and control protocol is local project code. The network test covers a trusted private link on loopback. It is not a security audit.

Versions and full license expressions are recorded in the manifest. Build prerequisites and the system runtime retain their own terms.
