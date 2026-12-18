# Private Windows releases

`Scripts/stable.ps1` operates the stable channel under the Windows account that provisioned it. Keep the files under `%LOCALAPPDATA%\Selecta Desktop Publisher\stable` out of the repository and the build. They contain the public channel settings, a protected Ed25519 signing key and a separate protected publishing credential. The app only reads a protected download grant in `%LOCALAPPDATA%\Selecta\UpdateAccess`. Signing is separate from Windows Authenticode. The installer does not carry a publisher certificate.

## Release a new version

Use a new app version in the workspace, npm manifests, lockfiles and Tauri config. Change the room protocol only when the shared behavior requires it. Use an isolated profile for QA.

```powershell
npm run check
./Scripts/stable.ps1 -Action Status
./Scripts/stable.ps1 -Action Build
./Scripts/stable.ps1 -Action Sign -Notes 'Brief description for the version panel.'
./Scripts/stable.ps1 -Action Publish
./Scripts/stable.ps1 -Action Status
```

Build makes an installer and an allowlisted ZIP. Sign checks the package, the compiled app channel, the clock and desktop versions, the file list and the key. Publish verifies the signature and uploads the ZIP to the inactive slot. It checks every byte returned from that slot before activating the signed notice. If the final network response is interrupted, check Status. Running Publish again with the same signed package is safe. Use one publisher at a time. No source control operation publishes an update.

The Worker at `dj-updates.basicbit.net` uses the dedicated `selecta-desktop-updates` KV namespace. Each slot holds up to 26 parts of 16 MiB. The signed notice is the only active pointer. Readers receive only that notice and its exact Windows archive. Worker bindings are RELEASES, HOST, SIGN_KEY, READ_HASH and WRITE_HASH. The last two are SHA-256 digests of independent random 32-byte credentials. The Worker has no signing key or plaintext token. Keep worker development URLs and previews off. Replication can take time. A stale response or incomplete download must never launch an unchecked executable.

## Verify or recover

The installed executable supports `--check-channel` and `--verify-channel` from a subprocess with redirected stdout. The first reads the signed notice and policy. The second downloads the archive, verifies all contents in a temporary folder and leaves the active program alone. A user can cancel an update under Help. Reopen the same Start menu shortcut after a failed first launch to return to the previous working version.

Preserve the Windows profile and its protected credentials. A copy of the protected files alone cannot provision another machine. Loss of the signing identity requires a new trusted installer to change the pinned key. Never substitute a test key or upload the user's Data directory.
