# Feature flags

Selecta builds in two kinds. A **release** build hides features that are not yet confirmed on real hardware or accounts. A **testing** build keeps everything on. Help → Diagnostics shows which kind is running.

The only list is the table in [flags.rs](../src-tauri/src/flags.rs). The frontend asks the backend for the resolved flags once at startup (`features` request) and keeps only the type in [flags.ts](../src/flags.ts).

| Flag | Release | Testing | When off |
| --- | --- | --- | --- |
| `flx` | off | on | No DDJ-FLX4, FLX6 or FLX10 profile: no auto-detection or port claim, no lights, jog screens or meter routing, no Check controls, jog calibration or MIDI ports picker. Generic MIDI Learn still works. |
| `asio` | off | on | The Audio outputs driver picker is hidden. ASIO drivers are not listed, inspected or opened. WASAPI is unchanged. |
| `steamvr` | off | on | View → Headset display is hidden and OpenVR is never started. |
| `beatport_signin` | off | on | No sign-in, saved grant, catalog search or downloads. The Catalog tab is hidden. Local purchases, playlists on disk and file matching still work. |
| `stems` | on | on | Studio stem preparation. The instant split is not a flag. |

Off means unreachable and idle, not deleted. Settings saved by a testing build (`controller-ports.json`, a Beatport grant, ASIO output choices, headset placement) stay on disk untouched and come back when the flag does.

## Choosing the build kind

The kind is fixed at compile time. `Scripts/stable.ps1 -Action Build` sets `SELECTA_BUILD=release` for its build. Every other build, including `npm run tauri dev` and a plain `Scripts/package.ps1`, is a testing build.

## Trying the release configuration

A testing build has a **Development** menu with a checkbox per flag. Choices are saved to `features.json` in the current profile and apply at the next start. A release build has no Development menu and ignores `features.json`; there is no environment variable or profile key that changes its flags.

## Graduating a feature

1. Change the release default in the table in `flags.rs` from `false` to `true`.
2. Update the row above and the release notes.
3. Run `npm run check`. The test in `flags.rs` lists what a release build must hide, so update it in the same change.

Once a flag has been on in releases for a version or two, delete its row, its `Flag` variant and its guards.
