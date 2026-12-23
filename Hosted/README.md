# Hosted room pilot

The pilot runs a separate Rust clock for each room. DJs mix locally. A browser can start a room, and the next DJ inherits ownership when the creator leaves. Moving the clock is disabled in these rooms. The host can read shared audio and room commands in memory. A crash ends the room.

## Local check

From the repository root on Windows with Edge or Chrome, Node 24, npm dependencies, Rust and the WASM target installed, run the following commands.

```powershell
cargo build --locked -p selecta-room --example hosted-clock
node web/build.mjs --wasm-only
node --test Hosted/broker.test.mjs
node Hosted/check.mjs
```

The check uses port 8797 for a local Wrangler relay, a temporary gateway with a random session cookie, and two isolated browser profiles under `work/hosted-check`. It creates a generated WAV on one DJ's computer, waits for the other DJ to receive it, closes the first browser mid-playback and checks audio output and room management on the second. It uses no real account or public room.

## Running the broker

The web build leaves creation off unless `VITE_SELECTA_HOSTED=1`. The pilot needs a same-origin authenticated gateway before it can serve real users. The repository supplies a test gateway only.

Start `node Hosted/broker.mjs` with the following environment variables. The broker listens on IPv4 loopback on port 8831 unless `PORT` overrides it.

- `SELECTA_HOSTED_CLOCK` is the absolute path to the built clock executable.
- `SELECTA_HOSTED_GATEWAY_KEY` is a random server-only secret. Use 32 random bytes encoded as base64url.
- `SELECTA_ROOMS_LOCAL` is the loopback relay address, including its port. The browser build must point `VITE_SELECTA_RELAY` at the same relay. Access to the public relay requires an explicit `SELECTA_HOSTED_PUBLIC_RELAY=1` with the local address unset.

The gateway must authenticate the session, allow only pilot accounts, check the exact origin and require a bodyless POST to `/api/hosted/rooms` with `X-Selecta-Host: 1`. Reject cross-origin requests. Replace any caller-supplied authorization and account headers with `Authorization: Bearer <gateway key>` and `X-Selecta-Account: <stable opaque account ID>`. Strip cookies before forwarding. Never log, cache or redirect responses. The returned ticket contains a private reconnect credential. Use the normal invite from the joined room when inviting DJs.

Each broker allows one active room per creator and four rooms total. Startup has a 15-second deadline. A clock exits after 30 seconds without a connected DJ, even if listeners remain. Broker shutdown also stops its clocks. Use process memory and CPU limits, restrict access to the loopback service and set gateway rate limits before any external trial. This pilot has no automatic recovery from a lost host or support for moving an existing room.
