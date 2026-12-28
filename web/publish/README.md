# Selecta Publisher

Publish one browser Stage feed to VRCDN, Twitch or a custom RTMP(S) server. The browser encodes H.264 and stereo AAC. This optional helper runs on the same computer and forwards those packets without transcoding. It needs no OBS or FFmpeg at runtime.

## Start a broadcast

1. From the repository root, run `cargo build --locked --release --manifest-path web/publish/Cargo.toml`. Find `selecta-publisher` (`.exe` on Windows) in the Cargo release directory, normally `web/publish/target/release`.
2. Save a private `profiles.json` **outside the checkout**. Keep only the destinations you use and replace each placeholder. The file contains plain text secrets. Restrict access to your own account.
3. Run `selecta-publisher profiles.json` in a terminal with the executable on your path. You can also pass the full paths to the executable and file. Restart the helper after editing profiles.
4. In Selecta's broadcast panel choose **Get a pairing code**. Enter the 12 characters from the local page, choose **Pair**, then close that page. Allow local network access if your browser asks.
5. Choose a profile, review the broadcast and confirm **Go live**. **Stop** ends the stream and keeps the browser paired. Close the helper when finished.

```json
{
  "origin": "https://selecta.basicbit.net",
  "profiles": [
    { "name": "Venue", "service": "VRCDN", "key": "<replace>" },
    { "name": "Channel", "service": "Twitch", "key": "<replace>" },
    {
      "name": "Studio",
      "service": "Custom",
      "server": "rtmps://example.org/live",
      "key": "<replace>"
    }
  ]
}
```

Use the exact site origin without a path or trailing slash. HTTPS is required except for local development on loopback. Choose up to 16 unique names. The paired browser sees only names and service labels. Keep URLs and secrets out of names.

Twitch uses its [global RTMPS ingest](https://dev.twitch.tv/docs/video-broadcast/reference/ingest). VRCDN uses the same plain RTMP endpoint as Selecta for Windows. **Plain RTMP sends the key and media without transport encryption.** Prefer RTMPS when the service supports it. For Custom, enter the server and application path separately from the stream key. RTMPS verifies the server certificate.

## Local connection

The helper listens only on `127.0.0.1:39783`. One browser session can pair at a time. A code expires after five minutes, five failed attempts or one successful pairing. If the connection fails, open [the local page](http://127.0.0.1:39783/) again to pair. Only run this on a computer you trust. Other local processes can reach the pairing page.

A live indication means the ingest accepted publishing and the helper sent the first video keyframe and audio. Check playback at the destination separately. If the stream stops unexpectedly, check the helper terminal for the reason.

## Local tests

Run these from this directory with the helper closed. The integration tests need Node 24 and FFmpeg with libx264. They use generated media and loopback receivers only.

```sh
cargo test --locked
cargo build --locked
npm ci --ignore-scripts
npm test
```

With OpenSSL installed, run `cargo test --locked -- --include-ignored` to also check a trusted local TLS connection and rejection of unknown or mismatched certificates. The test creates an ephemeral identity in memory.
