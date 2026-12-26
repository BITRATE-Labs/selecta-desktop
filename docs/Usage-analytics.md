# Optional Selecta usage reporting

A testing build without these variables has no Selecta reporting. A release build stops when they are missing, unless `Scripts/stable.ps1 -Action Build` gets `-WithoutUsageReporting`. Existing Windows users can still send counters to their own project independently. See [Privacy](Privacy.md#usage-reporting) for the choices.

## Configure a build

For Windows, Vite and Cargo must inherit the same values. A release build takes both from the environment, or else from `.env.production.local` in the repository or its main worktree, which Git ignores. Any other build needs both environment variables: a .env file alone reaches Vite and not native delivery.

| Variable | Value |
| --- | --- |
| VITE_SELECTA_POSTHOG_REGION | us or eu |
| VITE_SELECTA_POSTHOG_TOKEN | Public project token beginning with phc_ |

Never supply a personal API key. The project token ships in the client. The browser CSP permits the selected regional ingestion host. Web reporting runs only in production builds on https://selecta.basicbit.net. Native delivery requires a Windows production frontend and a non-lab profile. Development builds and local previews cannot send product events.

The client sends individual JSON requests to the regional [PostHog capture endpoint](https://posthog.com/docs/api/capture). There is no SDK, autocapture, replay or disk retry queue. Windows drops overflow after 32 pending reports. Revoking consent drops unsent summaries and cancels pending browser requests. It cannot retract a request already delivered. Configure retention and a private deletion contact before distributing a configured build.

## Check without network access

Run these checks from the repository root after installing dependencies.

~~~sh
node --test Tests/analytics.test.mjs Tests/analytics-runtime.test.mjs
cargo test --locked -p selecta-desktop product_reports_exclude_unknown_properties_and_labs
~~~

The tests intercept browser fetch and native IPC. They do not prove a live project receives or deletes events. Before enabling production reporting, validate the project and region, an opt-in and opt-out, distinct guest and signed-in profiles, and deletion using a separate test project.

## Interpret the results

- Count returning guests by browser profile or desktop installation. Signed-in activity uses a separate account analytics ID. A DJ name is an optional profile property and never a matching key.
- For day 1, 7 and 30 retention, require first_playback or room_audio_started again on the relevant day. Exclude users who have not had time to return. Only account IDs can measure cross-device use.
- Exclude partial sessions from startup funnels. A new opt-in starts a partial session immediately. A play_press indicates a recent Play pointer press. Other starts can include MIDI, a keyboard or automation.
- Compare room_join_started, room_joined and room_audio_started using visit and attempt. Output activity cannot prove anyone heard sound. A download click cannot prove installation.
- For a heatmap, sum region_summary presses by region and layout. Compare like layouts over the same period using layout_exposure seconds. Areas combine equivalent decks and panes. Click totals do not identify the song, playlist or control value.
- Count desk_issue by issue and app version. Each continuous fault counts once, including output loss, a failed room load or a room playback interruption. These events describe symptoms, not their causes.
- Divide control_summary presses by visible layout_exposure minutes. Misses are estimates from the preceding pointer press near a button. No coordinates leave the client. Compare matching layouts and pointer types.
