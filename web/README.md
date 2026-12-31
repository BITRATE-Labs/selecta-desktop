# Selecta on the web

Watch a live room in a desktop browser or take a deck as a DJ. The six-character address opens the decks, the waveforms and the mixer without a library, on a phone too. **Audio only** opens the player. Viewers can dismiss the welcome screen to watch silently and enable sound when ready. They can see the decks and mixer without entering a name or asking to play.

From B2B, use **Compact decks** for a smaller view or **Listen only** for the player. **Open Decks** invites someone to enter a DJ name and ask to play. The host controls admission. Private DJ invitations still grant immediate access. From **Practice**, use **B2B** to join with a code or pick a public room. Starting a room needs Selecta for Windows (see `PARITY.md`, Hosting).

## Links and the installed app

On Windows, a room link first tries the installed Selecta (`web/src/open-app.ts`). When nothing opens within a second and a half, the browser version follows. **Open in Selecta** and **Continue in the browser** choose, and this device remembers the last choice. **Open in Selecta** stays in the welcome window, the deck view and the player. Phones, other systems and automated browsers go straight to the browser version.

| Link                                              | Installed app, from 0.8.7 on           | Browser              |
| ------------------------------------------------- | -------------------------------------- | -------------------- |
| `/CODE`, `/#CODE`, `/#listen=CODE`, `/#join=CODE` | `selecta://join/CODE`, a listener      | decks                |
| `/l/CODE`, `/d/CODE`                              | the same                               | player               |
| `/j/CODE`                                         | the same, then ask to play in the room | decks with a request |
| `/#` and a private DJ invitation                  | `selecta://join/INVITATION`, a DJ      | joins as a DJ        |
| `/app#friend=NAME`                                | none                                   | friends              |

0.8.7 opens its room window with the code filled in and waits for **Join**. While it is in a room it shows that room instead. Later versions start listening at once when nothing would stop, and ask in one window otherwise. A DJ invitation always asks. It stays in the fragment, so no server gets it.

A page cannot ask a browser whether an app is installed. What it can rely on:

- Chrome and Edge take one such address without a click and then [no other until the next one](https://chromium.googlesource.com/chromium/src/+/main/chrome/browser/external_protocol/external_protocol_handler.cc). The same file does nothing but write to the console when no app is registered. It drops the question when the page that asked is gone, so this page waits.
- They ask before the first launch. The [box to always allow the site](https://learn.microsoft.com/en-us/deployedge/microsoft-edge-browser-policies/externalprotocoldialogshowalwaysopencheckbox) shows by default, on https only.
- Firefox [fails the load](https://github.com/mozilla-firefox/firefox/blob/main/uriloader/exthandler/nsExternalProtocolHandler.cpp) for an unknown scheme, which would replace a page with an error. A hidden frame keeps that out of sight. Without a click it allows one per ten seconds in frames (`dom.delay.block_external_protocol_in_iframes`).
- A request to a local port would need the [local network permission](https://developer.chrome.com/blog/local-network-access), so there is none.

`node web/check-open-app.mjs` runs the built site with a stand-in for the app. No check opens an installed Selecta.

## Link previews

The DJ app, room directory and download page each have a title, description and image that work without JavaScript. A short link can show the room and host when the room is publicly listed. Unlisted rooms, expired rooms, ambiguous codes and directory timeouts use the same generic card. Browser navigation skips the preview lookup. The Worker returns room pages with `noindex` and `no-store`. A chat app can keep a copy of a card it already fetched.

The deploy workflow runs `node web/check-hosting.mjs` with the directory containing its Wrangler installation. The check uses the built site, the configured Worker runtime and simulated services. It never joins a room or contacts a member account.

## Windows download

The room footer and shared links lead to `/download`. The page links directly to the Windows installer and portable ZIP on GitHub. Before deploying, check that the `%WINDOWS_RELEASE%` replacement in `web/vite.config.ts` names a published release with both files and `SHA256SUMS`. The desktop package version may be ahead of the public release.

After building the site, run `node web/check-download.mjs` to check the links and layout in an isolated browser. It writes desktop and phone screenshots to a temporary directory and does not fetch the installer.

## Practice

`/app` opens the same desk as the desktop app. Add local music, choose **Library → My computer** for a read-only visit to your desktop, or connect to Vault on builds that include it. Local tracks and edits stay in the browser unless you choose to share or upload them. The shared mixer runs in an AudioWorklet, with decoding on Workers. See `PARITY.md` for supported commands. The demo crate is available only to the local test harness.

```
npm run web:build
node web/check-practice.mjs      # plays the reference mix through the UI in headless Edge
node web/check-music.mjs         # your own music: 31 generated tracks through the page (needs ffmpeg)
node web/bench-practice.mjs      # audio-thread cost of two key-locked decks, in Node
node web/check-room.mjs 5        # a browser DJ in a room, against a local relay
node Tests/own-devices.mjs --browser  # desktop approval, search, read, playback and revoke on loopback
node Tests/own-devices.mjs --browser-ui  # same visit through the picker in muted headless Edge
```

`check-room.mjs` is what a guest with only a link does, against a local relay (`wrangler dev`) and the desktop's room code in a native process (`wasm/examples/web-host.rs`: the clock and a desktop DJ with a paced output, its master recorded). In muted headless Edge the guest opens the link, types a name, loads a file of its own on deck B, plays it synced over the host's deck A, plays the reference double on the beat, scratches with the mouse, talks to a second guest, stays through a new room code, a dropped network and a new clock, and leaves. Beside it a listener joins by code, and another one asks to play and becomes the desk in the same page. The guest's mix, the listener's mix and deck B's beats are compared with the host's. Results and 1440×900 screenshots go to `work/room-check/<run>/`; the numbers are in `PARITY.md`. On a busy computer give it more minutes: only seconds without a gap in the sound can be compared.

`check-music.mjs` generates test tracks once (`make-music.mjs`, into `work/music-test/`), compares the browser's decoders with the desktop's, adds the tracks through the page's file input, checks tags, search and filters, loads tracks while another plays, records a two-deck mix and renders it again natively, loads every track to measure memory, reloads, and saves screenshots under `work/music-check/<run>/`. The numbers are in `PARITY.md`.

`check-practice.mjs` drives the real controls (keys and clicks over the DevTools protocol), records the browser's master and events, renders the same events with the native engine (`wasm/examples/practice-replay.rs`) and compares the two like the listener check does. It also unmixes A and B from the master to check the fader moves and the bass swap, measures the audio thread with key lock on two decks, reloads to check the saved settings, and saves screenshots at 1440×900 and 1920×1080 under `work/practice-check/<run>/`.

## How it works

- **Rust, compiled to wasm** (`web/wasm`, wrapping `room/src/stage/listen.rs`): the room code to room id and key, the encrypted handshake, the version check, every room message, audio page verification, the room clock and the same mixer the desktop uses. Nothing in TypeScript parses the protocol or touches the key.
- **AudioWorklet** (`src/worklet.ts`): runs that wasm on the audio thread. It mixes 48 kHz frames, follows the room clock's rate the way the desktop output does, and keeps playing while the tab is in the background.
- **Page** (`src/room.ts`, `src/relay.ts`): opens the two WebSockets a room member uses (controls and audio pages), passes binary frames to and from the worklet, and reconnects after a drop. `src/relay.ts` is the only file that knows the relay's URLs and close codes.
- **Shared with the desktop** (`../src`): the name field (`name-step.tsx`, `welcome.css`), reaction bubbles (`bubbles.tsx`) and the room rules for the audience, requests and reactions (`shell-rules.ts`). None of them imports Tauri.

Every way in, room code or public list, joins with the listener key, so the page is an `Access::Listener` to the clock. It joins at "now": the clock admits it with the audio around each playhead and the listener skips the set's history (`Warm::skip`). On a 229 s set that took the join from 20.5 s of silence to 1.1 s and a reconnect from 3.3 s to 0.9 s (`check-relay.mjs`).

## Build

```
npm ci
npm run web:build        # web/dist: index.html, assets, listener.wasm, _headers
npm run web:check        # types, lint, wasm wrapper tests (after web:build)
```

Set `VITE_SELECTA_RELAY` at build time to change the relay. It defaults to `selecta-rooms.basicbit.net`. The content security policy in the page and `_headers` includes the relay and the destinations needed by the enabled integrations.

## A visit to your desktop

Choose **Allow browser once** in **Settings → Library → My computers** on the desktop, enter its code in **Library → My computer** on the web, and compare the name before approving. This works without a Vault account. Search and load use a single encrypted connection with its own relay address. The browser never joins a room to fetch a file.

The desktop sends pages of up to 80 search results. A selection reads a WAV, FLAC or MP3 of up to 128 MB in groups of four 256 KB blocks. The Worker checks the exact file hash before handing it to the normal scanner and mixer. The cache holds up to 256 MB of selected files across temporary sources. Each source keeps its own read permission. Disconnecting removes browser-only selections and cancels pending reads. An already loaded deck can finish playing.

## Optional browser Vault

The public build and the development server work without an account or the website source. Run `node web/check-vault.mjs` after a public build to check that a local desk opens without Vault traffic.

For an integration build, point `SELECTA_SDK_ROOT` at a prepared Selecta website checkout with its dependencies installed. Run `npm run web:build` and then `node web/check-vault.mjs` with that variable set. This compiles the website SDK into the browser transfer worker and runs the website’s in-memory test service. The check uses generated audio and two disposable members. It exercises device approval, private upload, a duplicate selection, sign-out, account separation and a verified download through the desk’s audio worklet. It requires Edge or Chrome.

### Enabling Vault on the hosted desk

1. The website service needs the device approval, key context, self-revocation, private upload, list and download routes. The desk sends these requests through its own Worker at `/api/vault/`. The approval link opens `trackselecta.com`. Encrypted audio travels directly to and from the signed storage address on `upbeat-cormorant-912.convex.cloud`. Storage must allow `https://selecta.basicbit.net` to GET files and POST `application/octet-stream`, including OPTIONS preflight. No account key or browser cookie is sent to file storage. The local test exercises separate browser origins with those permissions. Check the deployed headers separately.
2. Build the integration at the desktop revision being deployed. Review and publish only its browser bundle `web/dist/vault-transfer.js` at `https://trackselecta.com/vault-workers/<digest>.js`, replacing `<digest>` with the file’s lowercase SHA-256. Keep the website checkout and source maps out of the public repository.
3. Provision a random 32-byte secret as 64 lowercase hexadecimal characters in the hosting dashboard’s encrypted Worker secret named **SELECTA_VAULT_SESSION**. Keep it out of builds, repository variables and source control. The Worker seals each device credential in an HttpOnly, Secure, SameSite cookie. It also checks a per-tab identifier kept only in memory. Approval expires after five minutes and an approved tab can use the cookie for up to six hours. Rotating the secret expires all tabs.
4. Set the public desktop repository variable `SELECTA_VAULT_SHA256` to this digest. Run the manual website deployment on main. The workflow checks the digest, the adapter revision and the deployed bytes. If the bundle is unavailable or mismatched the deployment stops. An unset pin produces a desk with local music only. The workflow passes the pin to Wrangler for each deployment. Requests fail closed if either the pin or the session secret is missing. Refresh the bundle and the pin whenever `web/vault-transfer.mjs` or the SDK changes.
5. To reproduce that build without a website checkout, unset `SELECTA_SDK_ROOT`, set `SELECTA_VAULT_WORKER` to the downloaded bundle path and `SELECTA_VAULT_SHA256` to its approved digest, and run `npm run web:build`. The bundle is served by the desk’s origin. No private-repository credentials are needed.

## Try it locally

The browser can join a desktop clock on the same computer without the relay.

```
npm run web:dev                                              # http://localhost:5173
cargo run --release -p selecta-web --example web-host work/web-dev 600
```

`web-host` plays the generated demo crate and prints `INVITE selecta2/127.0.0.1:…`. Paste that invite into the code field.

## Audio check

```
node web/check-audio.mjs 90
```

This runs `web-host`, a loopback static server and headless Edge (or Chrome) through the DevTools protocol, as `Tests/lab-webview.mjs` does. The page joins, listens with its tab in the background for a quarter of the run, then drops both sockets and reconnects. For every second of mixer frames, both sides report a SHA-256, a 10 ms envelope and the time it was rendered (host) or reached the speakers (browser output timestamp). `work/web-check/<run>/result.json` holds the comparison. The check stays out of CI because headless audio timing on shared runners is not reliable.

The browser's mix is not bit-identical to the desktop's. Its floating-point maths functions come from Rust's own library instead of the Windows C runtime. The 10 ms envelopes agree to about 3 parts in 10 million.

## Deployment from GitHub

**Windows offline mixer** checks every push to main, including merges. After the checks pass, the deployment job builds the relay from the same commit and uses the tested website artifact. Before each deployment it checks that main still points to that commit. A service with the same bundle, configuration and assets as its last deployment only gets a health check. A website change alone leaves rooms connected.

The relay deploys first. The workflow checks for private listener codes and tests both directory routes. The website waits until the downloads in `web/dist/download.html` are public. If publication comes later, publishing a stable release already on main triggers another run on main. If the release comes first, merging it into main starts the run. To retry manually, run **Windows offline mixer** on main with the deployment box checked.

The GitHub environment `selecta-web` allows only the main branch. It supplies the variable `CLOUDFLARE_ACCOUNT_ID` and the secret `CLOUDFLARE_API_TOKEN` for the Wrangler step. Use a dedicated Workers deploy token scoped to the hosting account and zone.

The job compares the live home page, `/app`, `/download`, `/listener.wasm` and the optional Vault worker with the tested files. A mismatch fails the job. Inspect the last deployment before retrying. The workflow leaves staged rollouts alone and never rolls back automatically.

## Manual deployment and live room tests

If the deployment credential is unavailable, use the website artifact from a successful main push. Confirm that main still points at the run’s commit and that the desktop downloads are public. Verify the artifact digest, extract it into an empty `web/dist` at that commit and run `node Scripts/notes.mjs --check-web`. If Vault is enabled, check `vault-transfer.js` against the pinned digest and pass that same value with `--var "SELECTA_VAULT_SHA256:<digest>"` to Wrangler. Deploy using an authorized local sign-in. Compare the live pages and binaries with the artifact as in the workflow. Never copy a personal sign-in into CI.

The site uses a Cloudflare Worker with static assets (`web/wrangler.jsonc`, Worker `selecta-web`, custom domain `selecta.basicbit.net`). The Worker upgrades HTTP page requests to HTTPS, renders short links and handles the Vault metadata route. Unrecognized paths return a 404 page.

1. Deploy the relay (`Rooms/worker.mjs`, browser close codes and `v=1` lanes) to `selecta-rooms.basicbit.net`, and make sure its `ORIGINS` lists the site.
2. Build and deploy the site from the repository root after [approving the release notes](../docs/BUILD.md#publish-a-release). Wrangler checks that the site was built with that approval. Local builds and development still work before approval.

   ```
   npm ci
   npm run web:build
   npx wrangler deploy --config web/wrangler.jsonc
   ```

   Set `VITE_SELECTA_RELAY` for the build if the relay host differs.

3. Keep Cloudflare Web Analytics (automatic setup) off for `selecta.basicbit.net`. It injects a beacon script that the CSP blocks, so every page logs a CSP error.
4. Check the deployed site and live relay. Both list a room publicly on the live relay while they run:

   ```
   SELECTA_SITE=https://selecta.basicbit.net node web/check-relay.mjs 300 200
   SELECTA_SITE=https://selecta.basicbit.net node web/check-practice.mjs
   ```

   Each result's `console` must show no CSP or CORS errors.

The site uses no third-party scripts. Optional usage reporting requires a configured build and consent. See [Privacy](../docs/Privacy.md). The DJ app keeps deck settings, the catalogue and folder handles in the browser's IndexedDB; files stay local unless shared. No cross-origin isolation headers are needed.

## Known limits

- A browser can join a room as a DJ, not start one or keep its time (`PARITY.md`, Hosting). A clock offered to a browser DJ is declined with that reason.
- Add WAV, FLAC or MP3 files. A remembered folder (Chromium) needs **Reconnect your music folder** once per visit. In other browsers, or for individual files, pick the audio again after reloading.
- **Library → Music libraries** accepts a VirtualDJ folder or a `database.xml` and selected lists. The current profile saves a read-only snapshot, including cues and history. The browser can only match music you add separately, by unique file name and exact size. Choose the VirtualDJ files again to refresh. The browser accepts up to 128 MB of selected data and 32 MB per list. Live database discovery, Rekordbox and Serato links need the Windows app.
- Listeners are sent away before a clock handoff, as on the desktop (the next clock has a new code); a browser DJ follows the room to the next clock. A listener that joined with the room code follows it when the code changes.
- The browser's mix is not bit-identical to the desktop's (a different maths library). The envelopes agree to a few parts in a million: for a DJ once it has caught up with the set, for a listener without key lock and with Auto gain settled.
- Desktop browsers only. Safari is untested.
