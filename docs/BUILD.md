# Build Selecta on Windows

Use Windows x64, NSIS 3 for setup, the MSVC Rust toolchain with rustfmt and Clippy, the Windows SDK and C++ build tools, PowerShell 7, Node 24 and an installed WebView2 Runtime. Development tests involving real windows also use Python 3 and FFmpeg with libmp3lame, FLAC, libvorbis, libopus, AAC and libx264. The build was exercised with rustc 1.100.1, Node 24.22.2, npm 11.19.1, Python 3.12.10 and FFmpeg 7.1.1.

Run in PowerShell from the repository root. Dependency setup uses npm, Cargo and a local Python virtual environment. Use Python 3.12 x64 for the bundled library reader. The project keeps npm and Cargo caches in `work`. The build, checks and rehearsals work offline after setup. The OpenVR script downloads the Windows DLL from Valve and verifies its hash. Packaging runs that step automatically if needed.

~~~powershell
. ./init.ps1
npm ci --ignore-scripts
cargo fetch --locked --target x86_64-pc-windows-msvc
./Scripts/build-reader.ps1 -Restore
./Scripts/stem-runtime.ps1 -Fetch
./Scripts/openvr-runtime.ps1
npm run check
./Scripts/package.ps1
./Scripts/installer.ps1
~~~

While editing, run the test for the behavior that changed. Run **npm run check** once for the batch. Reserve the long rehearsals below for release milestones or an explicit request. They do not block ordinary development.

**npm run check** is the fast check. It runs Prettier, TypeScript, ESLint, rustfmt, workspace Clippy and the Rust tests including a generated 174 BPM double. The negative test contaminates a copy of the master with headphone-only playback and requires the signal check to reject it. A second check simulates a change of tempo master. It rejects a one-sample error even if another playing deck lands on the beat. The first run compiles dependencies. The check caches formatter, linter and TypeScript results under work. The Rust tests run every time. The Windows CI definition invokes the same command, then runs two-process checks.

The package command builds the React interface and Rust release, writes dependency notices and zips an explicit file list. Run **./Scripts/verify-archive.ps1** to check the ZIP or **Verify.ps1** in the extracted folder to verify the supplied files without touching personal data. Build and run tests with disposable copies in **work**.

For a change to file matching, reuse the fast check’s build cache and run the related cases alone.

~~~powershell
. ./init.ps1
$env:CARGO_TARGET_DIR = Join-Path $PWD 'target/verify'
node Tests/beatport.mjs
cargo test --locked --offline -p selecta-desktop --bin selecta-desktop 'beatport::music::'
~~~

Use `$app = ./Scripts/lab-app.ps1` for desktop tests that need music. This copies the release files into a disposable directory under `work` and generates audio only there. Pass `$app` as the test application folder. To run a signal test without the desktop, use `./Scripts/lab-app.ps1 -AudioOnly`.

[Recording comparisons](../Tests/recording-variants.py) use eight-second clips from three practice tracks and a single isolated desktop launch. Run this when the decoder or timing changes. Pass a fresh directory under **work** and the folder containing the development executable and its crate.

## Check Explorer drops, channel meters and replay

Use an unpacked build with the files under its `Selecta` directory. These checks create fresh test profiles and generate their own audio. Run each check in a new directory.

~~~powershell
$app = Join-Path (& ./Scripts/release-path.ps1) 'Selecta'
python -B -X utf8 Tests/drops.py work/check-drops $app
python -B -X utf8 Tests/meters.py work/check-meters $app
python -B -X utf8 Tests/replay.py work/check-replay $app
~~~

The drop check sends drag events with local files through the test window’s WebView2 debugging port. It checks the visible order after a linked playlist refresh, the playing deck, and the original XML and audio hashes. The meter check plays a steady tone on channels 1 and 2 and a 174 BPM drum signal on 3 and 4. Channel 2 has double trim and channel 4 has a quarter. Only the boosted peak should turn red. With all four faders closed the master should stay silent.

The replay check records without a WAV, drives the slider in the isolated test window and checks the exact frame after release. A second drag sends 600 input changes while listening. See `proof.json` for the number of seeks, preview positions and full desk updates.

## Optional release rehearsals

From the project root after building, use a new name for each trial.

**Upgrades.** Use `python -B Tests/profile-upgrade.py work/check-profiles <old-app-folder> <new-app-folder>` with two different packaged versions. The older executable creates disposable profiles. The newer one reopens them, checks preferences, controller routes and layout, and verifies original recordings by hash. For the signed updater, run `python -B Tests/updates.py work/check-updater <app-folder>` against an extracted package beside its ZIP. This uses a disposable signing key, runs offline and leaves the installed profile alone.

**Release channel.** Every build checks the public feed and key in `src-tauri/update-channel.json`: the `channel.json` and `Selecta-win-x64.zip` assets of the latest GitHub release. To test against another HTTPS feed, set `SELECTA_DESKTOP_UPDATE_FEED` and `SELECTA_DESKTOP_UPDATE_KEY` before building. `node Scripts/check-feed.mjs [folder-or-url]` verifies a feed's signature and archive the way the app does. Without an argument it checks the published release.

**Publish a release.** Bump the version, merge, then push an annotated tag whose message is the one-line note shown in **Help → Version and updates**:

~~~powershell
git tag -a v0.6.7 -m 'Brief description for the version panel.'
git push origin v0.6.7
~~~

[release.yml](../.github/workflows/release.yml) builds on windows-latest, packages the ZIP and NSIS installer, checks that `Selecta.exe` carries the committed channel, signs the notice with the `SELECTA_UPDATE_SIGNING_KEY` secret, verifies it against the committed key and creates a **draft** release with the installer, ZIP, `channel.json` and `SHA256SUMS`. Check the draft, then publish it. Publishing moves `releases/latest`, so every copy sees the update on its next check. Afterwards run `node Scripts/check-feed.mjs`.

`./Scripts/stable.ps1 -Action Build` and `-Action Sign -Notes '...'` run the same steps on this PC with the protected signing key under `%LOCALAPPDATA%\Selecta Desktop Publisher`. To set up the repository secret once from that key, run `node Scripts/channel-credentials.mjs export-to-github`. It pipes the key to `gh secret set` without displaying or saving it. To rotate the key, ship the new public key in a release signed with the old one. If the key is lost, existing copies need a manual reinstall.

**Room rehearsals**

~~~powershell
. ./init.ps1
./Scripts/verify-room.ps1 -Run first-room
./Scripts/verify-room.ps1 -Run session-checks -SessionsOnly -Doubles -Sets
~~~

The first run checks the desktop, controller learning, library, sampler, graphics under load, generated formats, a room with different output rates, clock transfers and up to 20 participants on virtual outputs. The second plays six short doubles and six 20-minute sets at normal speed. Allow about three hours and at least 20 GB of free space for the combined runs. [Rooms-Evidence.md](Rooms-Evidence.md) lists the individual checks and the distinction between sample alignment, input response and device timing.

## Source layout

| Directory | Responsibility |
| --- | --- |
| engine | Standalone Rust mixer, decoders, SHA-256 edit identity, synthesis, sample clock, transport, event history, WAV writer, part separation, paired transport, Color and Beat FX, source positions for continuing DSP state and isolated offline player |
| Rooms | Cloudflare relay for outbound desktop sockets, the public room list and the relay alarm. The module, rate limits, cron and Durable Object bindings live together here. |
| room | Shared coordinator for offline and private sessions, WebSocket, a standalone private room clock, seek-prioritized transfer, exact edit checks, ownership, network and rehearsal executables, common playlist editor and the local SelectaTool command line |
| src-tauri | Tauri 2 Windows desktop, WASAPI and selectable ASIO routing, DDJ-FLX4, FLX6 and FLX10 input, feedback and diagnostics, device-specific MIDI Learn, local collection, optional XML import, recording and explicit isolated QA modes |
| src | React and TypeScript decks, stacked waveform drawing, four-channel mixer, switchable pad banks, split library, saved layouts, replay and an isolated desktop test driver |
| Tests | Independent Node signal, CSV and screen assertions plus Windows process launchers |
| Scripts | Build, licenses, artwork, checks, set rehearsal and evidence extraction |
| outputs | Portable program, source archive, report and selected local evidence, ignored by Git |
| work | Local registries, screenshots, independent software captures, isolated profiles and run logs, ignored by Git |

The default check runs the relay pairing tests in memory. The following optional tests send generated tones over the live room service. Use a fresh output directory for each run and a built desktop folder containing both Selecta.exe and SelectaClock.exe.

~~~powershell
cargo run --release --locked -p selecta-room --bin room-check -- work/relay-check hosted
# Withhold 24 consecutive timing messages while both decks are playing.
cargo run --release --locked -p selecta-room --bin room-check -- work/relay-gap hosted --timing-gap
cargo build --release --locked --bin replay-check
python -B Tests/hosted.py work/desktop-code-check $app --replay
# To check a compatible earlier build, append --friend-app followed by its app folder.
~~~

The desktop test turns on Key Lock for deck 2 and raises its speed by the ratio 174/164. It checks the recorded level of each of three nearby tones against the frequencies the faster deck would play with Key Lock off. With `--replay`, it also rebuilds each recording from the original files and saved moves. To recheck those files without connecting, append `--inspect` to the same command.

The first checks reconnect, a change of leader, removal, code rotation and a late arrival. The second starts two isolated desktop processes with different source rates and compares their WAV files at the same room frames. Add `--inspect` to the second command to repeat the comparison without another network session. The deployed relay is separate from the updater. Changing its source does not publish the service.

The 48 kHz mixer can split a block at an individual sample. The audio callback does no disk I/O. The writer receives reusable buffers from a fixed pool, retaining the original callback boundaries and level measurements. The desktop warns when the drive falls two seconds behind. Exhaustion stops the recording and leaves live audio running. An incomplete recording has no completion marker. Moves and levels use the render clock. The desktop acknowledges a displayed state after a paint opportunity. The delayed-display test checks this estimate against recorded pixels. The offline player has no room control handle.

`SelectaClock` orders accepted moves and confirms which samples can be rendered. Each client checks the chosen edit, revision and available audio. The room uses separate WebSocket connections for controls and audio. Participants supply decoded audio blocks, while paths and headphone settings remain on their own machines. Any DJ can take over the clock by agreement. Each person chooses whether to record a WAV, a replay, both or neither. A clock transfer preserves the common timeline. There is no automatic recovery from losing the active clock.

## Room relay service

The relay in `Rooms/` runs on Cloudflare at `selecta-rooms.basicbit.net`. The old `selecta-rooms.perkcord-trials.workers.dev` host stays on the same Worker so 0.6.x builds keep connecting. Desktop builds use the host in `room/src/stage/edge.rs`. Set `SELECTA_ROOMS_HOST` before building to point a build somewhere else.

It needs the **Workers Paid** plan (about $5 a month). The free plan allows 100,000 Durable Object requests a day, roughly three hours of one remote person in a room. [Rooms.md](Rooms.md#what-a-room-costs) has the arithmetic.

One-time setup, in the Cloudflare account that owns basicbit.net:

1. Upgrade the account to Workers Paid.
2. Open **basicbit.net → Email → Email Routing** and enable it. Accept the MX and SPF records it offers. Under **Destination addresses**, add `basic@basicbit.net` and click the link in the verification email. The alarm can only email a verified destination. If the dashboard asks you to onboard the domain for sending, do that too. The alarm sends from `selecta-rooms@basicbit.net`.
3. Make sure no DNS record exists for `selecta-rooms.basicbit.net`. Deploying creates it.
4. Choose an operator token and store it: `npx wrangler secret put ADMIN_TOKEN --config Rooms/wrangler.jsonc`.
5. Deploy from the repository root: `npx wrangler deploy --config Rooms/wrangler.jsonc`. This adds the custom domain, the `Directory` object, the two new rate limits and the five-minute cron. Changing the source here never deploys it.
6. Check it: `curl https://selecta-rooms.basicbit.net/health` returns `{"service":"selecta-rooms","relay":2}`, and `curl https://selecta-rooms.basicbit.net/v1/rooms` returns `{"rooms":[]}`.
7. Send yourself a test alert: `curl -X POST https://selecta-rooms.basicbit.net/v1/admin -H "authorization: Bearer $TOKEN" -d '{"alert":"test"}'`.

Every five minutes the cron opens a leader, a guest and a return lane inside a room object, exchanges the first two frames and reads the public list. The first failure emails basic@basicbit.net. A failure that continues sends a reminder every six hours, and recovery sends one more. A full public list also counts as a failure, since it suggests abuse. The cron runs inside Cloudflare, so it cannot report a Cloudflare-wide outage or a broken DNS record. Add an outside uptime check on `/health` if that matters.

Operator controls, all with `-H "authorization: Bearer $TOKEN"` against `POST /v1/admin`:

| Body | Effect |
| --- | --- |
| `{"delist":"<room>"}` | Removes a listed room and refuses its listings until allowed again. `<room>` is the `room` field from the list. |
| `{"allow":"<room>"}` | Lifts that block. |
| `{"directory":false}` | Empties the public list and refuses new listings. Private rooms keep working. |
| `{"directory":true}` | Opens the list again. |
| `{"alert":"test"}` | Sends a test alert email. |

Without `ADMIN_TOKEN` the endpoint answers 404.

**Allowed browser pages.** The `ORIGINS` variable in `wrangler.jsonc` lists the pages that may open guest lanes and read the list. Requests from any other page get 403. Requests without an `Origin` header (the desktop) are unaffected.

**Local relay.** `node Tests/room-directory.mjs` starts `wrangler dev` on this computer, lists a room from one process and joins it as a listener from a second process. It needs network access once to fetch Wrangler. `SELECTA_ROOMS_LOCAL=127.0.0.1:<port>` points any debug or release build at such a local relay. Only loopback addresses are accepted.

## Optional analytics

Usage analytics is optional and off by default. To use your own PostHog Cloud project, open **Help → Usage analytics**, choose US or EU, enter its public project token, opt in and save. Sharing covers opening the app, opting in, creating or joining a room, receiving the clock, saving a recording and opening review. Events use a fresh random ID on each launch. They exclude music, paths, invitations, notes, controller data and DJ names. The receiver can see the network address. **Forget project** clears the local configuration when saved. Isolated tests never send analytics.
