# Selecta usage reporting

A Windows build with both variables below shares usage unless the DJ turns it off. Reports are identified by DJ name, and by account while signed in. The switch is on the Customize page of the first setup and in Settings → Privacy. An installation with no saved choice shows it once at start and sends nothing before that. A choice in 0.8.0 to share without the DJ name counts as no choice. The website shares only after a visitor turns it on.

A testing build without both variables has no Selecta reporting and no switch. A release build stops when they are missing, unless `Scripts/stable.ps1 -Action Build` gets `-WithoutUsageReporting`. Windows users can still send counters to their own project independently. See [Privacy](Privacy.md#usage-reporting) for what is sent.

In the DJ app, **Share usage with Selecta** also includes supported setting names for the guest profile or account that chose it. This includes the Windows default once the notice has been shown. Existing choices keep their previous scope until sharing is turned off and back on. Turning it off stops both reports.

## Configure a build

For Windows, Vite and Cargo must inherit the same values. A release build takes both from the environment, or else from `.env.production.local` in the repository or its main worktree, which Git ignores. Any other build needs both environment variables: a .env file alone reaches Vite and not native delivery.

| Variable | Value |
| --- | --- |
| VITE_SELECTA_POSTHOG_REGION | us or eu |
| VITE_SELECTA_POSTHOG_TOKEN | Public project token beginning with phc_ |

Never supply a personal API key. The project token ships in the client. The browser CSP permits the selected regional ingestion host. Web reporting runs only in production builds on https://selecta.basicbit.net. Native delivery requires a Windows production frontend and a non-lab profile. Development builds and local previews cannot send product events.

The client sends individual JSON requests to the regional [PostHog capture endpoint](https://posthog.com/docs/api/capture). There is no SDK, autocapture, replay or disk retry queue. Windows drops overflow after 32 pending reports. Turning sharing off drops unsent summaries and cancels pending browser requests. It cannot retract a request already delivered. Configure retention and a private deletion contact before distributing a configured build.

## Check without network access

Run these checks from the repository root after installing dependencies.

~~~sh
node --test Tests/analytics.test.mjs Tests/analytics-runtime.test.mjs
cargo test --locked --offline -p selecta-desktop --bin selecta-desktop analytics::tests
~~~

The tests intercept browser fetch and native IPC. They do not prove a live project receives or deletes events. Before enabling production reporting, validate the project and region, a first start, turning sharing off and on, distinct guest and signed-in profiles, and deletion using a separate test project.

## Interpret the results

- Count returning guests by browser profile or desktop installation. Signed-in activity uses a separate account analytics ID. The DJ name is a profile property, optional on the website, and never a matching key.
- For day 1, 7 and 30 retention, require first_playback or room_audio_started again on the relevant day. Exclude users who have not had time to return. Only account IDs can measure cross-device use.
- Exclude partial sessions from startup funnels. Turning sharing on, or signing in, starts a partial session immediately. A play_press indicates a recent Play pointer press. Other starts can include MIDI, a keyboard or automation.
- Compare room_join_started, room_joined and room_audio_started using visit and attempt. Output activity cannot prove anyone heard sound. A download click cannot prove installation.
- For a heatmap, sum region_summary presses by region and layout. Compare like layouts over the same period using layout_exposure seconds. Areas combine equivalent decks and panes. Click totals do not identify the song, playlist or control value.
- Count desk_issue by issue and app version. Each continuous fault counts once, including output loss, a failed room load or a room playback interruption. These events describe symptoms, not their causes.
- `library_quality` counts local tracks, title and artist corrections, missing and repeated artists before and after cleanup, mix labels, on-device checks and cover art. It includes the rules version. A long scan can send one progress report and one final report per visit. Use the latest report per reporting ID and version. Divide covers found or matched by files checked. Files still waiting have no result. Reports exclude images, paths, tags, model output and track identifiers.
- To check coverage, export `library_quality` events for a time window as JSON or NDJSON. In PowerShell run `Get-Content -Raw events.json | node Scripts/library-coverage.mjs`. Keep exports outside the repository. The report groups by platform, app version and rules version, keeping the latest sample per reporting ID in each group. Coverage weights each checked file equally. A blank percentage means nothing has been checked. Missing files and failed reads have separate counts. IDs can span devices or change at sign-in, so they cannot count unique listeners. Counts measure changes and gaps. Only inspecting the results can establish whether a correction is accurate.
- `settings_changed` contains one sorted list of distinct `names` from the settings registry. Only entries marked `usage` and neither held nor external qualify. Each desk visit reports at most once, at startup or opt-in. Empty lists are skipped. A name means the DJ chose that setting, even if it now matches the default. There is no breakdown by value, page, order or time of change.
- Divide control_summary presses by visible layout_exposure minutes. Misses are estimates from the preceding pointer press near a button. No coordinates leave the client. Compare matching layouts and pointer types.
