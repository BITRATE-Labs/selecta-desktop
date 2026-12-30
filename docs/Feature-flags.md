# Feature flags

Selecta builds in two kinds. A **release** build can hide a feature that is not yet confirmed on real hardware or accounts. A **testing** build keeps everything on. Right now every flag is on in both, so a release build hides nothing in this table. Release builds leave out the **Development** menu. Controls under **Candidates** start off. Help → Diagnostics shows which kind is running.

The only list is the table in [flags.rs](../src-tauri/src/flags.rs). The frontend asks the backend for the resolved flags once at startup (`features` request) and keeps only the type in [flags.ts](../src/flags.ts).

| Flag | Release | Testing | When off |
| --- | --- | --- | --- |
| `flx` | on | on | No DDJ-FLX4, FLX6 or FLX10 profile: no auto-detection or port claim, no lights, jog screens or meter routing, no Check controls, jog calibration or MIDI ports picker. Generic MIDI Learn still works. |
| `asio` | on | on | The Audio outputs driver picker is hidden. ASIO drivers are not listed, inspected or opened. WASAPI is unchanged. |
| `steamvr` | on | on | View → Headset display is hidden and OpenVR is never started. |
| `beatport_signin` | on | on | No sign-in, saved grant, account playlist sync, connection check, catalog search or downloads. The Catalog tab is hidden. Local purchases, playlists on disk, Rekordbox's cached Beatport playlists and file matching still work. |
| `stems` | on | on | Studio stem preparation. The instant split is not a flag. |
| `stage` | on | on | The Stage block in Audio outputs → OBS is hidden and the `stage` request is refused, so the local stage page ([Stage.md](Stage.md)) never listens. |
| `agent` | on | on | The Agent control block in Settings → Privacy is hidden and the `agent` request is refused, so the local agent API ([Agent-control.md](Agent-control.md)) never listens. |

Voice chat, the audience mic, **Ctrl+K** search, Serato and VirtualDJ libraries, My computers, track recognition, the waveform looks, mapping over live music and the performance warnings have no flag. Turning one of them off takes a new release. Check them by hand on a release build first ([Hardware.md](Hardware.md)).

Off means unreachable and idle, not deleted. Settings saved by a testing build (`controller-ports.json`, a Beatport grant, ASIO output choices, headset placement) stay on disk untouched and come back when the flag does.

## Choosing the build kind

The kind is fixed at compile time. `Scripts/stable.ps1 -Action Build` sets `SELECTA_BUILD=release` for its build. Every other build, including `npm run tauri dev` and a plain `Scripts/package.ps1`, is a testing build.

The Sign step refuses an app that reports itself as a testing build. A release package drops every passage in the shipped guides between `<!-- testing -->` and `<!-- /testing -->` (`Scripts/package.ps1`), and leaves out any guide listed in `$testingOnly` in `Scripts/Verify.ps1` (none at present). Packaging fails if a release guide still contains a marker. The updater only limits guide file names to a fixed list. It does not require any guide, so older copies accept a package without `DDJ-FLX10.md`.

## Trying the release configuration

In testing builds, the **Development** menu holds these switches. Choices are saved to `features.json` in the current profile and apply at the next start. A release build has no Development menu and ignores `features.json`; there is no environment variable or profile key that changes its flags.

## Graduating a feature

1. Change the release default in the table in `flags.rs` from `false` to `true`.
2. Update the row above and the release notes. Remove the feature's guides from `$testingOnly` in `Scripts/Verify.ps1` and the `<!-- testing -->` markers around its passages in the guides.
3. Run `npm run check`. The test in `flags.rs` lists what a release build must hide, so update it in the same change.

Once a flag has been on in releases for a version or two, delete its row, its `Flag` variant and its guards.

Beatport sign-in is enabled in both builds. Verify it with the **Check connection** against a live account. Check that sign-in, the playlist list and one playlist’s tracks all return 200 and that Help → Diagnostics lists no missing required field. Until then the account features have only met the offline fixtures in `Tests/beatport.py`. The sign-in window has shown Beatport’s real login page, signed out. It has only finished a sign-in on the local pages in `Tests/beatport-window.mjs`. If a real sign-in stops, the `beatport sign-in:` lines in the log show where. A mismatch in that report is fixed in the field table at the top of `src-tauri/src/desk/catalog/beatport/store.rs`.
