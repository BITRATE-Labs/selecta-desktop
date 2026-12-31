# Agent coverage

Every command Selecta for Windows answers, and how an agent reaches it
through [Agent control](Agent-control.md):

- **route**: a dedicated endpoint does this, through the same command the app sends.
- **selector**: a button with a `data-agent` name reaches it at Play (`GET /ui`, `POST /click`).
- **full**: `POST /do` sends it as the app does, at Full. A request that deletes data, or ends or replaces something in use, needs `"confirm": true`: stop and disarm recording, OBS feed off, OBS forget, controller off, `midi_patch`, `midi_decks` assign or reset, `track_tags` (replaces the tag definitions), `audio`, `review`, `retry`, `join`, `host`, room `transfer`, `revoke` or `propose`, `stem_cache` limits, playlist `replace`, `exclude` or `additions`, updates `restart`, and sharing `save`.
  Dialogs, Windows' own included, are read with `GET /dialog` and answered with `POST /dialog`.
- **ui**: the window answers it itself; the control that sends it is reachable through `POST /act` at Full.
- **internal**: the window sends it to draw itself. Not an operation.
- **refused** means the command is unavailable to agents, even at Full. Each row explains why.

`web/test/agent-coverage.test.ts` fails when a desktop command has no row
here, a row names a command that no longer exists, a route is missing, or a
`full` row is not a desk command. The Rust test
`the_coverage_doc_matches_what_full_allows` sends every `refused` and `full`
row to the agent's command check at Full and fails when the answer differs.

| Command | Reach | How, or why not |
| --- | --- | --- |
| `control` | route | `POST /do` and `POST /load` send engine changes (Play). |
| `phones` | route | `POST /do` named command: cue, master, sample, blend, level. |
| `midi_view` | route | `POST /do` named command: quantize per deck. |
| `stop_all` | full | `POST /do` at Full with `decks` as `[side, id, revision]` triples. `sampler` also stops pads. `unload` ejects instead. |
| `mix_pair` | full | `POST /do` with two `[side, id, revision]` entries in `decks`. For `action: "bass"` specify `on` and optionally `next_beat`. For a solo `fade` pass both current faders in `before` and both desired `levels`. |
| `reveal_track` | full | `POST /do` with a local library row ID to select its file in Explorer. Pass `epoch` for a linked library row. |
| `play_all` | full | `POST /do` at Full with the side, track ID and revision of each ready deck. |
| `dual` | route | `POST /do` named command. |
| `snapshot` | route | `GET /state` reads the same desk without draining the screen's levels. `POST /do` is refused. |
| `library` | route | `GET /library` searches it, without file paths. |
| `analysis` | route | `GET /track/{id}?analysis=1` measures a loaded track and never saves. |
| `visuals` | route | `GET /visuals` and `POST /scene`, through the window. `POST /visuals` changes the look without it. `status` in `GET /visuals`, and `visuals` in `GET /state`, say whether they are on screen in OBS. `output` there, and `visuals_output`, say who draws them. |
| `profiles` | refused | Only the DJ chooses a profile or creates a copy of their setup. |
| `broadcast` | refused | Only the DJ manages broadcast profiles and starts or stops a live stream. |
| `camera` | refused | Only the DJ turns the webcam on, with a click in **Visuals**. A webcam layer also needs the DJ's own Take. |
| `camera_frame` | internal | The window sends each webcam picture to Stage while the DJ has it on. |
| `stage` | route | `POST /scene` starts local Stage through the window when needed. |
| `room` | route | `POST /room/host` starts a room, private unless `public` names it (Full). |
| `offline` | route | `POST /room/leave` leaves the room (Full), with its checks. `POST /do` is refused. |
| `manage` | route | `POST /room/settings`, `POST /room/person` and `POST /room/leave` (Full). Closing through `POST /do` is refused. |
| `lead` | route | `POST /room/person` with `lead` offers the clock (Full). |
| `sharing` | route | `GET /sharing` and `POST /sharing`: trust a DJ, sharing rules, whole library (Full). `POST /room/settings` `share_library` too. Voice chat messages (`action: voice`) are refused. |
| `disarm_recording` | route | `POST /room/host` saves an open automatic recording, as the dialog does. |
| `settings` | route | `GET /settings` and `POST /settings` for individual controls. The full preferences document stays in the window. |
| `deck_setting` | route | `POST /settings` deck keys (Play). |
| `takes` | selector | The `takes` button opens the takes list. Nothing is played or changed. |
| `agent` | route | `POST /access` lowers the level. Raising it is refused at every level. |
| `agent_bridge` | refused | The window's half of `/ui`, `/act` and `/scene` only. |
| `join` | full | `POST /do` at Full, as the app sends it. |
| `host` | full | `POST /do` at Full, as the app sends it. |
| `cancel_room` | full | `POST /do` at Full, as the app sends it. |
| `react` | full | `POST /do` at Full, for the room or the current track on a deck. |
| `annotate` | refused | Only the DJ sends chat and annotations or draws, pins and clears marks. |
| `preview` | full | `POST /do` at Full, as the app sends it. |
| `pointer` | full | `POST /do` at Full, as the app sends it. |
| `public_rooms` | full | `POST /do` at Full, as the app sends it. |
| `obs` | route | `POST /settings` `obs.output` turns the audio feed on and off (Full; off needs `confirm`). |
| `obs_control` | full | `POST /do` at Full, as the app sends it. `watch` is the window's own poll: read `visuals` and `visuals_output` in `GET /state` instead. `output` with `way` (`spout` or `page`), `rate` (30 or 60) or `transparent` chooses who draws the picture. `always` with a `venue` sends it also without OBS. `plugin` opens the page of the OBS plugin. |
| `audio` | route | `POST /settings` `audio_outputs` (Full), without a microphone. |
| `voice_key` | refused | Only the DJ chooses how to talk in voice chat. |
| `discord_activity` | refused | Only the DJ chooses whether to show a room or track on Discord. |
| `local_audio` | full | `POST /do` at Full, as the app sends it. Turning on `mic` or `miccue` is refused: only the DJ opens a microphone. |
| `desktop_cue` | full | `POST /do` at Full, as the app sends it. |
| `desktop_cue_level` | full | `POST /do` at Full, as the app sends it. |
| `audio_devices` | full | `POST /do` at Full, as the app sends it. |
| `asio_drivers` | full | `POST /do` at Full, as the app sends it. |
| `asio_inspect` | full | `POST /do` at Full, as the app sends it. |
| `speakers` | route | `POST /settings` `speakers` (Full). |
| `devices` | full | `POST /do` at Full, as the app sends it. |
| `midi` | full | `POST /do` at Full, as the app sends it. |
| `midi_ports` | full | `POST /do` at Full, as the app sends it. |
| `midi_patch` | full | `POST /do` at Full, as the app sends it. |
| `midi_decks` | full | Change controller assignments and select a deck on either side. |
| `midi_options` | full | `POST /do` at Full, as the app sends it. |
| `midi_pickup` | full | `POST /do` at Full, as the app sends it. |
| `midi_check` | full | `POST /do` at Full, as the app sends it. |
| `calibrate` | full | `POST /do` at Full, as the app sends it. |
| `binding` | full | `POST /do` at Full, as the app sends it. |
| `headset` | full | `POST /do` at Full, as the app sends it. |
| `headset_state` | full | `POST /do` at Full, as the app sends it. |
| `headset_pixels` | internal | Frames for the headset view. |
| `stage_shown` | internal | Keeps the Spout output’s picture coming to its monitor. |
| `stem_cache` | route | `POST /settings` `stem_cache` (Full; lowering needs `confirm`). Clearing: `POST /do` with `confirm`. |
| `stems` | full | `POST /do` at Full, as the app sends it. |
| `buffer_hints` | refused | The window sends it to draw itself. |
| `cues` | full | `POST /do` at Full, as the app sends it. |
| `pads` | full | `POST /do` at Full, as the app sends it. |
| `bank` | full | `POST /do` at Full, as the app sends it. |
| `pad` | full | `POST /do` at Full, as the app sends it. |
| `playlist` | route | `GET /playlists` reads; `POST /playlists` creates, renames, adds, removes, moves and deletes (Full). Other edits: `POST /do`. |
| `track_tags` | full | The library editor updates personal tag definitions and selected tracks together. |
| `playlist_accept` | route | `POST /playlists` `import` reads the file and accepts it (Full). |
| `playlist_pick` | route | `POST /playlists` `import` takes a path (Full). The file dialog itself is refused in `POST /do`. |
| `playlist_export` | full | `POST /do` at Full, as the app sends it. |
| `privacy` | full | `POST /do` at Full, as the app sends it. |
| `previews` | route | `POST /settings` `previews` (Full). |
| `xml` | full | `POST /do` at Full, as the app sends it. |
| `cancel_xml` | full | `POST /do` at Full, as the app sends it. |
| `import` | full | `POST /do` at Full. Send `path`, a folder on this PC; without it a folder dialog opens. |
| `cancel_import` | full | `POST /do` at Full, as the app sends it. |
| `computers` | full | `POST /do` at Full. List and browse tracks; removing needs `confirm`. Pairing (`offer`, `join`, `decide`) is refused: it opens a whole library to another computer. |
| `pick_computer` | ui | Loading a row of another computer's list, through `POST /act` at Full. |
| `prepare_local` | full | `POST /do` at Full, as the app sends it. |
| `edit` | full | `POST /do` at Full, as the app sends it. |
| `reference_file` | full | `POST /do` at Full, as the app sends it. |
| `drop_files` | full | `POST /do` at Full, as the app sends it. |
| `record_phrases` | full | `POST /do` at Full, as the app sends it. |
| `cancel_grids` | full | `POST /do` at Full, as the app sends it. |
| `native_resolve` | full | `POST /do` at Full, as the app sends it. |
| `cover` | full | `POST /do` at Full, as the app sends it. |
| `moment` | full | `POST /do` at Full, as the app sends it. |
| `record_flag` | full | `POST /do` at Full, as the app sends it. |
| `arm_recording` | full | `POST /do` at Full, as the app sends it. |
| `start` | route | `POST /record` `start`, solo or in a room (Full). |
| `stop` | route | `POST /record` `stop` (Full, needs `confirm`). |
| `recordings` | full | `POST /do` at Full. Choosing a folder needs `path`; without it the dialog is refused. |
| `review` | full | `POST /do` at Full, as the app sends it. |
| `listen` | full | `POST /do` at Full, as the app sends it. |
| `seek` | full | `POST /do` at Full, as the app sends it. |
| `review_range` | full | `POST /do` at Full, as the app sends it. |
| `export` | full | `POST /do` at Full, as the app sends it. |
| `retry` | full | `POST /do` at Full, as the app sends it. |
| `tracklist_copy` | full | `POST /do` at Full, as the app sends it. |
| `tracklist_package` | full | `POST /do` at Full, as the app sends it. |
| `tracklist_preview` | full | `POST /do` at Full, as the app sends it. |
| `tracklist_save` | full | `POST /do` at Full, as the app sends it. |
| `tracklist_sources` | full | `POST /do` at Full, as the app sends it. |
| `clip_open` | full | `POST /do` at Full, as the app sends it. |
| `clip_close` | full | `POST /do` at Full, as the app sends it. |
| `clip_preview` | full | `POST /do` at Full, as the app sends it. |
| `clip_at` | full | `POST /do` at Full, as the app sends it. |
| `clip_stop` | full | `POST /do` at Full, as the app sends it. |
| `clip_wave` | full | `POST /do` at Full, as the app sends it. |
| `clip_save` | full | `POST /do` at Full, as the app sends it. |
| `clip_copy` | ui | The clip editor's Copy button, through `POST /act` at Full. |
| `sample_open` | full | `POST /do` at Full, as the app sends it. |
| `sample_wave` | full | `POST /do` at Full, as the app sends it. |
| `sample_edit` | full | `POST /do` at Full, as the app sends it. |
| `sample_listen` | full | `POST /do` at Full, as the app sends it. |
| `sample_stop` | full | `POST /do` at Full, as the app sends it. |
| `drop_open` | full | `POST /do` at Full, as the app sends it. |
| `drop_listen` | full | `POST /do` at Full, as the app sends it. |
| `drop_stop` | full | `POST /do` at Full, as the app sends it. |
| `drop_mix` | full | `POST /do` at Full, as the app sends it. |
| `drop_status` | full | `POST /do` at Full, as the app sends it. |
| `cue_listen` | full | `POST /do` at Full, as the app sends it. |
| `cue_stop` | full | `POST /do` at Full, as the app sends it. |
| `spectrum` | full | `POST /do` at Full, as the app sends it. |
| `shown` | refused | The window sends it to draw itself. |
| `caption` | ui | The window buttons, through `POST /act` at Full. To close Selecta use `POST /quit`. |
| `transport_view` | internal | The window reads deck transport to draw. `GET /state` reads the same. |
| `library_index` | internal | The window reads the library index to draw. Use `GET /library`. |
| `waveform` | internal | The window reads waveforms to draw. |
| `part_window` | internal | The window reads stem waveforms to draw. |
| `log` | internal | The window writes its own log line. |
| `pick_native` | ui | The file picker buttons, through `POST /act` at Full. |
| `diagnostics` | ui | Help > Send diagnostics, through `POST /act` at Full. |
| `display` | internal | The window reads its display layout to draw. |
| `selecta` | full | `POST /do` at Full. The DJ controls sign-in, account details and Friends. |
| `selecta_apply` | full | `POST /do` at Full, as the app sends it. |
| `selecta_send` | refused | Only the DJ chooses which playlists to send to the account. |
| `selecta_download` | full | `POST /do` at Full, as the app sends it. |
| `selecta_vault` | refused | Only the DJ chooses which tracks to store in the Vault or download from it. |
| `selecta_analytics` | full | The DJ alone can enable settings reports. Agents cannot send them. |
| `vrdex` | full | `POST /do` at Full, as the app sends it. |
| `vrdex_picture` | full | `POST /do` at Full, as the app sends it. |
| `vrdex_sets` | full | `POST /do` at Full, as the app sends it. |
| `beatport` | full | `POST /do` at Full. Sign-in and disconnect are refused. |
| `soundcloud_connect` | refused | Signs in to the DJ's SoundCloud account. |
| `soundcloud_set` | refused | Only the DJ can see private uploads, link a set, send its audio or disconnect SoundCloud. |
| `soundcloud_playlists` | full | `POST /do` at Full, as the app sends it. |
| `soundcloud_search` | full | `POST /do` at Full, as the app sends it. |
| `soundcloud_upload_page` | full | `POST /do` at Full, as the app sends it. |
| `open_friends` | full | `POST /do` at Full, as the app sends it. |
| `privacy_page` | full | `POST /do` at Full, as the app sends it. |
| `repository_page` | full | `POST /do` at Full opens the Selecta repository on GitHub. |
| `usage_settings` | full | `POST /do` at Full, as the app sends it. |
| `usage_set` | route | `POST /settings` `usage_analytics` (Full). The project token is refused. |
| `features` | full | `POST /do` at Full, as the app sends it. |
| `feature_set` | route | `POST /settings` `feature.<name>` in testing builds (Full). |
| `build` | full | `POST /do` at Full, as the app sends it. |
| `updates` | route | `POST /settings` `updates` sets the policy (Full). Check and install: `POST /do`. |
| `qa_arm` | refused | For tests only. |
| `qa_blocks` | refused | For tests only. |
| `qa_bus` | refused | For tests only. |
| `qa_code` | refused | For tests only. |
| `qa_cut` | refused | For tests only. |
| `qa_device` | refused | For tests only. |
| `qa_duplicate` | refused | For tests only. |
| `qa_exit` | refused | For tests only. |
| `qa_guard` | refused | For tests only. |
| `qa_invite` | refused | For tests only. |
| `qa_join` | refused | For tests only. |
| `qa_lights` | refused | For tests only. |
| `qa_midi` | refused | For tests only. |
| `qa_phase` | refused | For tests only. |
| `qa_read` | refused | For tests only. |
| `qa_release` | refused | For tests only. |
| `qa_result` | refused | For tests only. |
| `qa_room_code` | refused | For tests only. |
| `qa_room_delay` | refused | For tests only. |
| `qa_screen` | refused | For tests only. |
| `qa_stall` | refused | For tests only. |
| `qa_workload` | refused | For tests only. |
