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

## Test the first launch

Run any line again for a fresh profile. Desktop uses your local release build. Pass `-Executable` to try a different candidate. Website and WebApp open separate Edge profiles on the public site. Add `-Site http://localhost:5173` to test a local site.

~~~powershell
./Scripts/first-run.ps1 Desktop
./Scripts/first-run.ps1 Website
./Scripts/first-run.ps1 WebApp
~~~

Desktop shows **Candidate** above the decks. It runs normal setup with an empty library, keeps hardware MIDI disconnected and skips updates and usage reports. The launcher prints the folder for each run. Keep it to investigate a bug or delete it after closing the test window. Signing in still connects to the account you choose.

## Test a change

While editing, run the test for the behavior that changed. Run **npm run check** once for the batch. Reserve the long rehearsals below for release milestones or an explicit request. They do not block ordinary development.

**npm run check** is the fast check. It runs Prettier, TypeScript, ESLint, rustfmt, workspace Clippy and the Rust tests including a generated 174 BPM double. The negative test contaminates a copy of the master with headphone-only playback and requires the signal check to reject it. A second check simulates a change of tempo master. It rejects a one-sample error even if another playing deck lands on the beat. The first run compiles dependencies. The check caches formatter, linter and TypeScript results under work. The Rust tests run every time. `npm run check -- web`, `shaders`, `lint` or `test` runs one part. GitHub runs the parts side by side on every pushed branch, together with the two-process checks.

The package command builds the React interface and Rust release, writes dependency notices and zips an explicit file list. Run **./Scripts/verify-archive.ps1** to check the ZIP or **Verify.ps1** in the extracted folder to verify the supplied files without touching personal data. Build and run tests with disposable copies in **work**.

For a change to file matching, reuse the fast check’s build cache and run the related cases alone.

~~~powershell
. ./init.ps1
$env:CARGO_TARGET_DIR = Join-Path $PWD 'target/verify'
node Tests/beatport.mjs
npm run build; node Tests/beatport-list-view.mjs
cargo test --locked --offline -p selecta-desktop --bin selecta-desktop 'beatport::music::'
~~~

Use `$app = ./Scripts/lab-app.ps1` for desktop tests that need music. This copies the release files into a disposable directory under `work` and generates audio only there. Pass `$app` as the test application folder. To run a signal test without the desktop, use `./Scripts/lab-app.ps1 -AudioOnly`.

[Recording comparisons](../Tests/recording-variants.py) use eight-second clips from three practice tracks and a single isolated desktop launch. Run this when the decoder or timing changes. Pass a fresh directory under **work** and the folder containing the development executable and its crate.

The sound defaults of a new profile (headroom, compressor, limiter, soft clip and Auto gain) were chosen as a set on real tracks: each alone, then up to four synced with Key Lock at ±6%, a breakdown and its return. Change one only with the same cases. `cargo run --release -p selecta-engine --example master-lab -- <tracks.json> try='{"lift_threshold":-26}'` compares settings on your own tracks, alone, in their breakdowns and in two-track blends, and prints only numbers. The list holds library entries, or is the word `generated` for made-up music. The second table shows what is left of the groove: how far the gain moves inside one beat in each band, the kick's attack against its body, the balance of bass and mids, and the drift over eight bars. `--render <folder> <tracks.json>` writes equally loud WAVs to compare by ear.

[Same recording](../Tests/same-recording/README.md) judges any method that says which files hold the same recording. Run it before a change to how tracks are linked without asking.

## Check account and Vault integration locally

In a prepared website checkout set `SELECTA_BRIDGE_PART_BYTES` to `1048576`, so that files of a few megabytes are stored in parts, and run `pnpm exec vitest run --config packages/schema/desktop-bridge/vitest.config.ts`. The bridge serves the website routes on loopback with disposable accounts and in-memory storage. In this checkout, set `SELECTA_BRIDGE` to its loopback HTTP origin and run `cargo test --locked -p selecta-desktop --bin selecta-desktop vault::tests::website -- --ignored --test-threads=1`. Stop the bridge after the tests. Browser approval pages and deployed storage limits still require separate verification.

## Measure how quickly an action shows

[Tests/bench.mjs](../Tests/bench.mjs) times an action in the real interface with a fake desk in headless Edge. It reports when each milestone was first visible, flicker, how the waveform moved, frames drawn, React commits, blocked time and layout shift. Median and worst of all runs.

~~~powershell
npm run build
node Tests/bench.mjs play pause load --json work/before.json
# change something, then
npm run build
node Tests/bench.mjs play pause load --compare work/before.json
~~~

Run it without a name for the list of scenarios. `all` runs every one, `--runs N` sets the number of presses and `--dist folder` measures another build. A new scenario is a few lines in `scenarios`: the page, the state before each run, one press and its milestones, each a condition in the page. [live-desk.mjs](../Tests/live-desk.mjs) holds the delays of the fake desk. Its numbers compare two builds. They leave out the sound card, a real graphics card and the time Windows takes.

For the native half of a load, `cargo run --release -p selecta-engine --example track-load -- <audio file>` times the file check, decode, grid and waveform. In real use every load writes one line to the log: `load: 330 s of sound after 412 ms, 0 ms of them queued`.

## Measure a start

[Tests/startup.py](../Tests/startup.py) starts the real program with a made-up library of 10,000 tracks and a linked Rekordbox index, and reports each step as median and worst. It needs Python with psutil and websockets, and Pillow for pictures.

~~~powershell
npm run build
cargo build --release --locked -p selecta-desktop --bin selecta-desktop
python Tests/startup.py target/release/selecta-desktop.exe work/start-1 --json work/before.json
# change something and build again, then
python Tests/startup.py target/release/selecta-desktop.exe work/start-2 --compare work/before.json
~~~

`--case` picks one: `cold` starts with nothing running, `tray` opens from the tray icon, `again` starts a second time with the window minimized, and `crash` ends Selecta while a deck plays and checks that the decks and the window come back. `back` is the time until the decks are loaded again. To compare two builds on a busy PC, run them in turn. `--frames` saves the window every 100 ms instead. Each run has its own portable copy, library and window lock, opens on a desktop nobody sees and leaves the speakers alone. A copy marked with `Data/.isolated` never opens a controller, and with `SELECTA_SILENT=1` no sound device.

In real use every start writes one line to the log, counted in milliseconds from when Windows created the program: `startup: … window 566, … decks 981, tracks 1204, linked 2010 ms`. `tracks` is the library on screen. `linked` is the same after the linked libraries have opened.

## Leave nothing running

A check closes every browser, server and copy of Selecta it started, also when it fails. Start browsers with `browser()` in [cdp.mjs](../web/cdp.mjs) and call `close()` in `finally`. A script that starts Edge itself needs `--edge-skip-compat-layer-relaunch`: without it Edge restarts at launch, and stopping the process you started leaves the real browser running. It also needs `--disable-features=msWindowTabManagerPublic`: without it every tab stays in Alt+Tab after Edge is gone, headless or not.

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

**Stage through Spout.** `python -B Tests/spout-output.py <desktop test program> <folder with SpoutDX.lib and SpoutDX.dll>` sends the built Stage page to a receiver in another process, linked to the [released Spout library](https://github.com/leadedge/Spout2/releases/tag/2.007.018). It measures rate, delay, colour and a clear background, then breaks the page, the browser, the graphics process and the device in turn. It draws on the graphics card and needs 12 GB of its memory free. Add `steady`, `pair` or `stirred` for a run of about three minutes that watches memory, handles and missed pictures. `python -B Tests/spout-app.py <selecta-desktop.exe> <the same folder>` runs Selecta itself from **Visuals** to a picture in another program, against a made-up OBS. Build the page with `npm run build` and the program with `cargo test -p selecta-desktop --bin selecta-desktop --no-run` first.

**Upgrades.** Use `python -B Tests/profile-upgrade.py work/check-profiles <old-app-folder> <new-app-folder>` with two different packaged versions. The older executable creates disposable profiles. The newer one reopens them, checks preferences, controller routes and layout, and verifies original recordings by hash. For the signed updater, run `python -B Tests/updates.py work/check-updater <app-folder>` against an extracted package beside its ZIP. This uses a disposable signing key, runs offline and leaves the installed profile alone.

**One update from start to finish.** [Tests/update-path.py](../Tests/update-path.py) runs an old and a new program with a feed on this computer, a throwaway key and the isolated copy of `Tests/startup.py`. It cuts, stalls and damages the download, closes and ends Selecta in the middle, then presses once and waits for the new version with the same library and decks. Only testing builds accept such a feed. It also needs Python's cryptography.

~~~powershell
# test.key is a new Ed25519 key in PEM, and the second value its public key in hex.
$env:SELECTA_DESKTOP_UPDATE_FEED = 'http://127.0.0.1:48917/channel.json'
$env:SELECTA_DESKTOP_UPDATE_KEY = '<public key>'
npm run build
cargo build --release --offline --workspace --bin selecta-desktop --bin selecta-tool --bin selecta-clock
# Copy the three programs to work/old. Raise the version in package.json,
# Cargo.toml and src-tauri/tauri.conf.json, build both again, copy them to
# work/new and undo it.
python -B Tests/update-path.py work/old work/new work/test.key work/update-path
~~~

**Release channel.** Every build checks the public feed and key in `src-tauri/update-channel.json`: the `channel.json` and `Selecta-win-x64.zip` assets of the latest GitHub release. To test against another HTTPS feed, set `SELECTA_DESKTOP_UPDATE_FEED` and `SELECTA_DESKTOP_UPDATE_KEY` before building. `node Scripts/check-feed.mjs [folder-or-url]` verifies a feed's signature and archive the way the app does. Without an argument it checks the published release.

## Publish a release

1. Write `src/notes/0.8.1.md`. Start with up to 500 characters of plain text for the update notice. The app and the release page show the full Markdown. Use HTTPS for links. Put PNG, WebP or JPEG pictures in `src/notes/0.8.1/`. Two pictures in one paragraph appear side by side, with their alt text as captions. For example, `![Before](0.8.1/before.webp) ![After](0.8.1/after.webp)`. The build rejects raw HTML and missing pictures.
2. Run `node Scripts/notes.mjs 0.8.1` to review the exact wording, including changed settings, interface labels and the usage notice. Open the listed pictures too. Only after the owner approves the exact text and pictures, run `node Scripts/notes.mjs 0.8.1 --approve <hash>` with that review’s hash. Commit the notes, pictures and `src/notes/approved.json`. A change invalidates the approval.
3. Run `node Scripts/release.mjs 0.8.1 --dry-run`. It lists every problem, or shows the plan.
4. Run `node Scripts/release.mjs 0.8.1 --push`. It sets the version, commits on `release/0.8.1`, tags that commit, pushes the branch, waits for the checks and only then pushes the tag. Without `--push` everything stays on this PC and it prints the commands.
5. Approve the **release** environment if GitHub asks. Try the draft, then publish it. Every copy sees the update on its next check. Run `node Scripts/check-feed.mjs` afterwards.

For a local trial before approval, use `./Scripts/stable.ps1 -Action Build -TestBuild`. Signing needs a fresh build after approval. Keep `build-notes.json` beside the ZIP until signing. The website checks the approval before publishing.

| Workflow | Runs on | Result |
| --- | --- | --- |
| [check.yml](../.github/workflows/check.yml) | Every branch push and pull request | Five parallel jobs. On `release/*` it also builds the ZIP and installer without a cache and records where they were built. |
| [preview.yml](../.github/workflows/preview.yml) | A push to `preview/*`, or **Run workflow** | A portable test copy with updates off, kept two days. `gh run download <run>` fetches it. Unpack it into a new folder. |
| [release.yml](../.github/workflows/release.yml) | A `v*` tag | Refuses a commit whose `release/*` checks did not pass. Signs the files that run built and makes a **draft**. |

**If the checks fail,** the tag was not pushed. Commit the fix on `release/0.8.1`, run `git tag -d v0.8.1` and repeat step 4. The built files are kept three days. After that, re-run all jobs of the check first.

**Retried tests.** Only the timing tests named in [nextest.toml](../.config/nextest.toml) may run again, twice at most. The run page lists each one.

**Website and room relay.** Every push to main, including a merged pull request, [deploys changed services](../web/README.md#deployment-from-github) after checks pass. The website waits for the desktop downloads. Publishing a stable release already on main starts a fresh check of main.

Desktop updates require no Selecta member token. When a separate account website deployment changes signed-in access, open the [member read check](https://trackselecta.com/library/release-check) in a signed-in browser. Only `SELECTA member reads passed.` confirms success. Never ask for or save a session token.

**Usage reporting.** A release build stops without the two values in [Usage analytics](Usage-analytics.md#configure-a-build). On GitHub they come from repository variables of the same names. On this PC they come from the environment or `.env.production.local` in the repository or its main worktree. `./Scripts/stable.ps1 -Action Build -WithoutUsageReporting` allows a build that has none.

**Signing key.** GitHub refuses every release until this is done. Create a GitHub environment named `release`, limited to `v*` tags with a required reviewer. Then run `node Scripts/channel-credentials.mjs export-to-github`, which pipes the key there without displaying or saving it, and delete the older repository secret. To rotate the key, ship the new public key in a release signed with the old one. If the key is lost, existing copies need a manual reinstall.

**Without GitHub.** `./Scripts/stable.ps1 -Action Build`, then `-Action Sign`, runs the same steps with the protected key under `%LOCALAPPDATA%\Selecta Desktop Publisher`.

## Room rehearsals

~~~powershell
. ./init.ps1
./Scripts/verify-room.ps1 -Run first-room
./Scripts/verify-room.ps1 -Run session-checks -SessionsOnly -Doubles -Sets
~~~

The first run checks the desktop, controller learning, library, sampler, graphics under load, generated formats, a room with different output rates, clock transfers and up to 21 participants on virtual outputs. The second plays six short doubles and six 20-minute sets at normal speed. Allow about three hours and at least 20 GB of free space for the combined runs. [Rooms-Evidence.md](Rooms-Evidence.md) lists the individual checks and the distinction between sample alignment, input response and device timing.

## Source layout

| Directory | Responsibility |
| --- | --- |
| engine | Standalone Rust mixer, decoders, SHA-256 edit identity, synthesis, sample clock, transport, event history, WAV writer, part separation, paired transport, Color and Beat FX, source positions for continuing DSP state and isolated offline player |
| Rooms | Cloudflare relay for outbound desktop sockets, and the public room list. The module, rate limits and Durable Object bindings live together here. |
| room | Shared coordinator for offline and private sessions, WebSocket, a standalone private room clock, seek-prioritized transfer, exact edit checks, ownership, network and rehearsal executables, common playlist editor and the local SelectaTool command line |
| src-tauri | Tauri 2 Windows desktop, WASAPI and selectable ASIO routing, [DDJ controller](Controllers.md) input, feedback and diagnostics, device-specific MIDI Learn, local collection, optional XML import, recording and explicit isolated QA modes |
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

The 48 kHz mixer can split a block at an individual sample. The audio callback does no disk I/O. The writer receives reusable buffers from a fixed pool, and joins their level measurements into rows of up to 50 ms, or one row for any length of silence. It compresses the logs as it goes and makes them readable up to that point every two seconds. The WAV stays as it is until the recording is finished. The desktop then packs it ([pack.rs](../engine/src/take/pack.rs)), only while nothing plays, records, sends sound out or shares a room. The sample position of every row stays exact. The desktop warns when the drive falls two seconds behind. Exhaustion stops the recording and leaves live audio running. An incomplete recording has no completion marker. Moves and levels use the render clock. The desktop acknowledges a displayed state after a paint opportunity. The delayed-display test checks this estimate against recorded pixels. The offline player has no room control handle.

`SelectaClock` orders accepted moves and confirms which samples can be rendered. Each client checks the chosen edit, revision and available audio. The room uses separate WebSocket connections for controls and audio. Participants supply decoded audio blocks, while paths and headphone settings remain on their own machines. Any DJ can take over the clock by agreement. Each person chooses whether to record a WAV, a replay, both or neither. A clock transfer preserves the common timeline. There is no automatic recovery from losing the active clock.

## Room relay service

The relay in `Rooms/` runs on Cloudflare at `selecta-rooms.basicbit.net`. The old `workers.dev` host stays on the same Worker so 0.6.x builds keep connecting. Desktop builds use the host in `room/src/stage/edge.rs`. Set `SELECTA_ROOMS_HOST` before building to point a build somewhere else.

It needs the **Workers Paid** plan (about $5 a month). The free plan allows 100,000 Durable Object requests a day, roughly three hours of one remote person in a room. [Rooms.md](Rooms.md#what-a-room-costs) has the arithmetic.

One-time setup, in the Cloudflare account that owns basicbit.net:

1. Upgrade the account to Workers Paid.
2. Make sure no DNS record exists for `selecta-rooms.basicbit.net`. Deploying creates it.
3. Choose an operator token and store it: `npx wrangler secret put ADMIN_TOKEN --config Rooms/wrangler.jsonc`.
4. Deploy from the repository root: `npx wrangler deploy --config Rooms/wrangler.jsonc`. This adds the custom domain, the `Directory` object and the two new rate limits.
5. Check it: `curl https://selecta-rooms.basicbit.net/health` returns a relay version of 2 and `listenerCodes` set to `true`. The `/v1/rooms` response has a `rooms` array.

Each successful main build checks the live relay’s health, public directory and listener lookup. Cloudflare’s Workers dashboard shows requests, errors and logs.

Operator controls, all with `-H "authorization: Bearer $TOKEN"` against `POST /v1/admin`:

| Body | Effect |
| --- | --- |
| `{"delist":"<room>"}` | Removes a listed room and refuses its listings until allowed again. `<room>` is the `room` field from the list. |
| `{"allow":"<room>"}` | Lifts that block. |
| `{"directory":false}` | Empties the public list and refuses new listings. Private rooms keep working. |
| `{"directory":true}` | Opens the list again. |

Without `ADMIN_TOKEN` the endpoint answers 404.

**Allowed browser pages.** The `ORIGINS` variable in `wrangler.jsonc` lists the pages that may open guest lanes and read the list. Requests from any other page get 403. Requests without an `Origin` header (the desktop) are unaffected.

**Local relay.** `node Tests/room-directory.mjs` starts `wrangler dev` on this computer, lists a room from one process and joins it as a listener from a second process. It needs network access once to fetch Wrangler. `SELECTA_ROOMS_LOCAL=127.0.0.1:<port>` points any debug or release build at such a local relay. Only loopback addresses are accepted. `node Tests/own-devices.mjs` uses the same kind of relay to pair two temporary libraries and copy tracks between them.

## Discord activity

For Windows builds, set `SELECTA_DISCORD_APPLICATION_ID` to the numeric Application ID from the Discord Developer Portal. The build workflow reads the repository variable of the same name. You can also set it when launching the desktop app. A release build stops without it. Other builds leave the integration off. Test profiles and candidate builds skip it.

Activity uses the local Discord desktop client. You can reuse an application registered for sign-in. No bot token or client secret is needed. Check the Join button from a second account while the DJ is playing in a listed room.

## Usage reporting

A build has it only with the two PostHog variables. See [Usage analytics](Usage-analytics.md) for desktop and web configuration, defaults, identity and verification.
