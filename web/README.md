# Selecta on the web

A static site for listening to a Selecta room in a desktop browser, and for playing in one. Type a room code or pick a public room, press **Start listening**, and hear the room's mix with who is on which deck. Listening is anonymous. Reacting or asking to play asks for a name, rejoins with it (a gap of a quarter second measured) and then does it. When the host accepts, the same page becomes Selecta's desk, in the room, without a reload: take a free deck and play your own track or a demo. From **Practice**, **B2B** opens the desktop's own room dialog: join with a code or from the public list. Starting a room needs Selecta for Windows (see `PARITY.md`, Hosting).

## Practice

`practice.html` (**Practice** on the home page) runs Selecta's own desk UI from `../src` in the tab, on the generated demo crate and on your own WAV, FLAC and MP3 files: import a folder (**Library → Import folder once…**) or drop files on the page, then search, filter, load, play, cue, set hot cues, edit the grid, loop, mix. The desk rules come from the shared `selecta-desk` crate, the audio from the same engine as the desktop, both in an AudioWorklet (`src/practice-worklet.ts`, `wasm/src/desk.rs`); tracks are read and decoded by the desktop's decoders on Workers (`src/music.ts`, `src/decode-worker.ts`). `src/tauri.ts` stands in for the Tauri API. What else the desktop UI asks for, and why the browser says no for now, is the command table in `PARITY.md`; those menu items are disabled with the reason. Deck settings, the catalogue and where your music is stay in this browser's IndexedDB; tracks are never uploaded or changed.

```
npm run web:build
node web/check-practice.mjs      # plays the reference mix through the UI in headless Edge
node web/check-music.mjs         # your own music: 31 generated tracks through the page (needs ffmpeg)
node web/bench-practice.mjs      # audio-thread cost of two key-locked decks, in Node
node web/check-room.mjs 5        # a browser DJ in a room, against a local relay
```

`check-room.mjs` runs a local relay (`wrangler dev`), the desktop's room code in a native process (`wasm/examples/web-host.rs`: the clock and a desktop DJ with a paced output, its master recorded) and muted headless Edge. A practice page joins by code through the B2B dialog, takes deck B with its own generated 174 BPM track and plays it synced over the host's deck A; a listener page joins by code; the two play the reference double on the beat; the room code changes and the clock moves to another desktop DJ; the page's sockets drop; and a listener asks to play, is accepted and becomes the desk in the same page. The host's master is rendered again natively from its events and compared, B's beats are timed against A's in it, and each page's output is timed against the host's. Results and 1440×900 screenshots go to `work/room-check/<run>/`; the numbers are in `PARITY.md`.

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

The relay host is fixed at build time: `VITE_SELECTA_RELAY=rooms.example.net npm run web:build`. It defaults to `selecta-rooms.basicbit.net`. The Content-Security-Policy (meta tag and `_headers`) allows only this site and that relay.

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

## Continuous deployment

The Windows offline mixer workflow publishes the tested web build on pushes to main. To retry, run that workflow on main from GitHub Actions. A newer main commit supersedes an older build before upload to Cloudflare.

The GitHub environment `selecta-web` allows only the main branch. It supplies the variable `CLOUDFLARE_ACCOUNT_ID` and the secret `CLOUDFLARE_API_TOKEN` for the Wrangler step. Use a dedicated Workers deploy token scoped to the hosting account and zone.

After publishing, the job compares the live home page, `/practice` and `/listener.wasm` with the uploaded files. A failed comparison flags the release for investigation. It does not roll back the Worker. The relay and desktop have separate release processes.

## Manual deployment and live room tests

The site is a Worker with static assets only (`web/wrangler.jsonc`, Worker `selecta-web`, custom domain `selecta.basicbit.net`).

1. Deploy the relay (`Rooms/worker.mjs`, browser close codes and `v=1` lanes) to `selecta-rooms.basicbit.net`, and make sure its `ORIGINS` lists the site.
2. Build and deploy the site from the repository root:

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

The site has no server code, analytics or third-party scripts. Practice keeps deck settings, the catalogue and folder handles in the browser's IndexedDB; music files are read where they are and never uploaded; listening stores nothing. No cross-origin isolation headers are needed.

## Known limits

- A browser can join a room as a DJ, not start one or keep its time (`PARITY.md`, Hosting). A clock offered to a browser DJ is declined with that reason.
- Your own music: WAV, FLAC and MP3. A remembered folder (Chromium) needs **Reconnect your music folder** once per visit; in other browsers, and for files dropped one by one, tracks are for that visit only. No playlists, sampler, cover art or rekordbox, Serato or VirtualDJ libraries yet.
- Listeners are sent away before a clock handoff, as on the desktop (the next clock has a new code); a browser DJ follows the room to the next clock. A listener that joined with the room code follows it when the code changes.
- The browser's mix is not bit-identical to the desktop's (different maths library, and joining skips ahead). The envelopes agree to a few parts in a million.
- Desktop browsers only. Safari is untested.
