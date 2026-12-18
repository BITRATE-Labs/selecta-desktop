# Selecta on the web

A static site for listening to a Selecta room in a desktop browser. Type a room code or pick a public room, press **Start listening**, and hear the room's mix with who is on which deck.

## How it works

- **Rust, compiled to wasm** (`web/wasm`, wrapping `room/src/stage/listen.rs`): the room code to room id and key, the encrypted handshake, the version check, every room message, audio page verification, the room clock and the same mixer the desktop uses. Nothing in TypeScript parses the protocol or touches the key.
- **AudioWorklet** (`src/worklet.ts`): runs that wasm on the audio thread. It mixes 48 kHz frames, follows the room clock's rate the way the desktop output does, and keeps playing while the tab is in the background.
- **Page** (`src/room.ts`, `src/relay.ts`): opens the two WebSockets a room member uses (controls and audio pages), passes binary frames to and from the worklet, and reconnects after a drop. `src/relay.ts` is the only file that knows the relay's URLs.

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

## Deploy (one time, by the author)

1. Merge the relay changes listed under **Needs from the relay** and deploy the relay to `selecta-rooms.basicbit.net`.
2. In Cloudflare, create a Pages project (or a Worker with static assets) from this repository with build command `npm ci && npm run web:build` and output directory `web/dist`. Set `VITE_SELECTA_RELAY` if the relay host differs.
3. Add the custom domain `selecta.basicbit.net`.
4. Open the site, join a room from the desktop app, and check the browser console shows no CSP errors.

The site has no server code, analytics or third-party scripts and stores nothing.

## Needs from the relay

The page cannot reach today's relay. `Rooms/worker.mjs` rejects any request with an `Origin` header and reads the room and role from `x-selecta-*` headers, which a browser WebSocket cannot send. `src/relay.ts` is coded against these shapes, ready to rename:

- `GET wss://<relay>/v1?room=<64 hex>&role=listener`, allowed from `https://selecta.basicbit.net` and `http://localhost:*`. The page opens two of these per join, like a desktop guest. Each must be paired with a leader `peer` lane, exactly as `guest` is. The listener sends encrypted frames upstream too, so the role cannot be receive-only at the socket level. Its first frame is 72 bytes, like a guest's.
- A refused join should finish the WebSocket handshake and close with code `4404` (no such room) or `4429` (room full or rate limited). A browser cannot read an HTTP 404 or 429 from a failed handshake.
- `GET https://<relay>/v1/rooms` returning `{ "rooms": [{ "name", "code", "djs": [names], "listeners": n }] }` with CORS for the site's origin. A public room has to publish its code, because the key derives from it.

## Known limits

- The clock treats a browser listener as a DJ. It appears in the room's people list, counts toward removal votes and could be chosen as owner. DJs wait for **Ready** on a new deck until the listener has the audio around the playhead too. The listener answers a clock handoff by reconnecting instead of taking part, which can make the handoff fail. Fixing this needs a listener flag in the join message and clock rules that skip listeners. That belongs to the room protocol, not the page.
- Joining mixes the room's recent history before the first sound, a quarter second of audio per callback. A long set takes a few seconds to join.
- Desktop browsers only. Safari is untested.
