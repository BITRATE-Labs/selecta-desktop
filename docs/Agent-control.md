# Agent control

AI agents on this computer can operate Selecta: read the decks and the
library, load tracks, work the controls and, at Full, do anything you can
do in the app. Every change an agent makes goes through the same path as a
mouse or MIDI change, so the usual rules apply (you can't load onto a playing
deck, private tracks stay private in a room, a new recording format waits
for the next recording, and so on). The window shows each change at once. When an
agent changes a control that is on screen, its outline flashes, so you always
see what changed. You can still move anything yourself at any time. Agents
never lock a control.

## Turning it on

Available in desktop builds. Open **Settings → Privacy → Agent control**
and pick an access level. Selecta remembers it in your profile and restores
it at the next start. A new profile starts Off; nothing turns it on for you.

| Level | What an agent can do                                                                                                                                                                                                                                                |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Off   | Nothing. No port is open.                                                                                                                                                                                                                                           |
| Watch | Read state, controls, library, visuals, settings, visible controls and events.                                                                                                                                                                                      |
| Play  | Watch, plus load tracks, move controls, switch visuals, change the view (`view.*` settings, deck preferences) and press tagged buttons.                                                                                                                             |
| Full  | Anything you can do in the app: rooms (host, settings, people, public listing by name, leave), sharing and trusting DJs, every setting including devices, recording, stems, updates, analytics consent and feature flags, library edits, and every visible control. |

Refused at every level: account sign-in and tokens, and an agent raising
its own access (it may lower it with `POST /access`). Anything that deletes
your data, or ends or replaces something in use (recording, the OBS feed,
the controller, audio outputs, a playlist's contents, trusted friends),
needs `"confirm": true` in the request, the same question the app asks you
first. When a launch raises the level, Selecta says so on screen.

Full opens network sessions when an agent hosts, and lets the DJs you admit
browse and load your shareable library. Only Full sees the room code and DJ
links, because anyone with the link can join as a DJ.

Why remembered: the address and token live in `agent-local.json` in your
profile, readable by any program running as you, and the server answers only
on 127.0.0.1. Resetting access at each start protected nothing those
programs could not already do.

### Setting access from outside the window

```powershell
Selecta.exe --agent-access full
```

`off`, `watch`, `play` and `full` are accepted (`host`, an earlier name, means
Full). Nothing else can share the command line. It is remembered exactly as
if you had chosen it in Agent control, and the log records it. If Selecta is
already open, the new launch hands the level to the open window within a
second and exits. Any program running as you can do this, so it guards
against websites and other users, not against your own software. Agents are
told to ask you for a level, never to raise it themselves.

### Hosting in one command

```powershell
./Scripts/agent.ps1 host Home -ShareLibrary on -DeckControl on
./Scripts/agent.ps1 room
```

`host` starts Selecta with `--agent-access full` if it is not running, waits
for the window, hosts a private room, applies the options and prints the DJ
link. `room` reports who is in the room, its settings and the links. Other
actions: `access full` (any level, also for an open window), `room-settings`,
`person dj-2 -Do owner`, `leave [-Close] [-Force]`, `settings`,
`set sync -Value true`, `set -Json '{"view.zoom":16}'`, `sharing`, `events`,
`act <selector> -Do set -Value 16`, `playlists [key]`,
`playlist import -File C:\Sets\Friday.m3u8`,
`playlist move -Json '{"key":"...","id":"...","from":3,"to":1}'`,
`load <id>`, `eject 2`, `record start`, `record stop -Confirm`, `obs on`,
`dialog`, `dialog Cancel`, `quit` and `do -Json '[...]'`.

At Full the live API edits the library through the commands the app uses
(`POST /do`). [SelectaTool playlist ingest](Local%20tool.md#add-files-and-provider-references-to-a-private-playlist)
still works with the desktop closed.

On the same PC, use the local client from the repository. It reads the
current profile address without displaying it. For example, if the inventory
includes Prism and Full frame is at revision 10, run these commands.

```powershell
./Scripts/agent.ps1 visuals
./Scripts/agent.ps1 preview prism
./Scripts/agent.ps1 take prism -Revision 10
./Scripts/agent.ps1 visuals
./Scripts/agent.ps1 ui
```

**Copy agent address** copies `http://127.0.0.1:<port>/<token>/`. Give it to
the agent. The port and token are kept in `agent-local.json` in the profile,
so the address survives a restart. **Stop agent** drops access to Watch and
issues a new token, so the agent you gave the old address to is shut out;
Watch is remembered. Switching to Off closes the port and also issues a new
token.

The server answers only on 127.0.0.1, only for the token path, and only when
the `Host` header is that exact address. Requests above the current level get
`403` with a message naming the level to choose. At most 64 actions per
`/do` and about 50 requests a second; beyond that, `429`.

## MCP server

Agents that speak MCP (Claude Code, Codex, T3 Code, Executor's local
connections) can use `SelectaTool mcp`, a stdio MCP server installed beside
Selecta. It finds the running desktop through `agent-local.json` in the
profile, never shows the address or token, and needs the same access levels
as the endpoints below. Run `SelectaTool help mcp` to list tools and
`SelectaTool help mcp load_track` to see one tool's arguments. Both work offline.

For controller mapping, ask the DJ to open MIDI Learn. The `midi_learn` tool
lists targets with `{"action":"targets"}`. With Full access, read `{"action":"status"}`,
then pass the current `session.ticket` in `{"action":"select","target":"a.play","ticket":1}`.
The DJ moves a hardware control and confirms the binding in Selecta.

Claude Code, for every project:

```powershell
claude mcp add --scope user --transport stdio selecta-desk -- "$env:LOCALAPPDATA\Programs\Selecta\SelectaTool.exe" mcp
```

Or a project `.mcp.json`:

```json
{
  "mcpServers": {
    "selecta-desk": {
      "type": "stdio",
      "command": "${LOCALAPPDATA}\\Programs\\Selecta\\SelectaTool.exe",
      "args": ["mcp"]
    }
  }
}
```

Other clients take the same command and `mcp` argument. For a portable or
development build, run that build's `SelectaTool.exe mcp`, or add
`--profile <data folder>` to point at another profile.

## Conventions

- `deck` fields are 1-based (deck 1 is the first deck). Raw engine changes in
  `/do` keep the engine's 0-based `side`.
- Times are seconds; positions are also given in source frames (48 kHz).
- Settings (faders, EQ, tempo, sync) come from the planned board, which is
  what the screen shows. Position and playing come from the deck as it
  sounds now.
- Levels in `/state` are a partial reading: they hold the peaks since the
  screen last read them, so they can read low. The agent never takes them
  from the screen.

## Endpoints

Below, `$A` is the copied address, for example
`A=http://127.0.0.1:52011/0123456789abcdef0123456789abcdef`.

### `GET $A/state` (Watch)

Frame and time, then per deck: track (id, title, artist, key, private),
ready, playing, position, bar and beat from the grid, phrase from the phrase markers, BPM, speed, sync,
loose (moved off the beat by hand), leader and master, key lock, loop, mixer (trim, EQ, colour, fader, assign,
part EQ, headphone cue), stems, time and bars to the drop, level. Then the
crossfader, master, Color FX, Beat FX, output stage, headphones, levels,
recording, microphone (`on_air`, `in_headphones`), room and the agent's own
level. `health` lists what is wrong now (`items`: kind, text, since, reading,
cause, do), the numbers behind it and how often each warning came up since
Selecta opened (`earlier`). `numbers` has all that the Performance panel shows:
sound load now, its worst of ten seconds and of five minutes, `sound_history`
(the worst of each five seconds, oldest first), late frames, room delay and
buffer, recording minutes, power, processor and memory. `selecta_cpu` and
`selecta_mb` are measured only while someone looks: null on the first request,
there two seconds later. `view.loadMeter` hides the meter.

    curl $A/state

### `GET $A/controls` (Watch)

Every engine control: name, per deck or mixer-wide, kind, range, whether
out-of-range values are clamped or refused, a note, and whether agents may
use it.

    curl $A/controls

### `GET $A/visuals` (Watch)

Returns available media and saved layout names and sizes, the current preview,
Program and revision for each output, Stage status and monitor position.
Reading this leaves the visual workspace closed and does not start Stage.

`status` is what the title bar shows, as of `checked`: `state` (`off`,
`ready`, `in-obs`, `on-air` or `not-showing`), the reason in `text`, what to
`do`, `since`, `serious`, `streaming` and how many `pages` are open. The same
is in `GET /state` as `visuals`. It cannot tell if something covers the
visuals in OBS. It never holds the Stage address or names from OBS.

`output` says who draws the picture OBS gets: `way` is `spout` when Selecta
draws and sends it, or `page` when OBS draws the web page. `senders` lists
each picture that is sent, with its `name`, `size`, `rate`, `sending`,
`frames` and any `fault`. `plugin` is false when OBS has no Spout plugin,
`always` lists the venues that are sent also while OBS has no source for them,
`offer` is true while the DJ is being asked, and `note` says why Selecta went
to the web page by itself (`card` or `stopped`). The same is in `GET /state`
as `visuals_output`. To change it, at Full:

    curl "$A/do" -d '{"actions":[{"cmd":"obs_control","action":"output","way":"spout","venue":"orbit"}]}'
    curl "$A/do" -d '{"actions":[{"cmd":"obs_control","action":"output","rate":60,"transparent":true}]}'

    curl "$A/do" -d '{"actions":[{"cmd":"obs_control","action":"output","always":true,"venue":"orbit"}]}'

Selecta refuses this while OBS is live. `always` works at any time.

`actions` lists what `POST /visuals` can do.

### `POST $A/visuals` (Play)

`{"do": "visuals.next"}` or another name from `actions`, such as
`visuals.show-tunnel`. The pad mapped to it in MIDI Learn does the same. It
needs no open page and changes the picture the audience sees at once.

    curl "$A/visuals" -d '{"do":"visuals.show-tunnel"}'

### `POST $A/scene` (Play)

Use a saved layout name from the inventory. The venue is `simple` for Full
frame or `orbit` for Orbit. Preview prepares the draft without changing
Program. Take publishes the named layout and persists Program. Both start
local Stage if needed and stop automatic switching. They leave the editor
closed if it was closed. Window capture requires a manual Take.
Supply the revision from the last read to reject intervening changes.

    curl "$A/visuals"
    curl "$A/scene" -d '{"action":"preview","venue":"simple","name":"prism"}'
    curl "$A/scene" -d '{"action":"take","venue":"simple","name":"prism","fadeMs":500}'
    curl "$A/visuals"

### `GET $A/ui` (Watch)

`controls`: every visible, enabled control in the window (buttons,
checkboxes, switches, selects, text and number inputs, sliders, menu items,
tabs, draggable rows), each with a `selector`, `role`, `label`, state
(`pressed`, `checked`, `value`, `disabled`, `expanded`), `accepts` (true and
false, the listed values, a range, or text) and the `level` it needs. A
selector is the control's `data-agent`, `data-id` or `data-midi`, else the
nearest named region and the control's own label, such as
`settings-decks/smart-deck-loading`. Names are unique at read time: repeats
get `#1`, `#2` and `ambiguous: true`. A modal limits the list to the modal.
Below Full only buttons tagged with `data-agent` are listed. Password and
sign-in fields, anything marked `data-agent-secret` and Agent control itself
are never listed. Nothing else on the page is read, and nothing is evaluated.
A question about a live microphone or line input lists only its keep button.
Turning inputs off stays with the DJ, at every level.

### `POST $A/click` (Play)

`{"selector": ...}` from the latest read. Missing, ambiguous, hidden or
disabled controls fail. Selectors starting with `room.` or `host.` need Full.
A `host.` button leaves a room or finishes a recording the DJ started, so only
press it when the DJ asked. Prefer a dedicated route when one exists. App
commands run one at a time and time out after five seconds. Check state
before retrying a timed-out request.

    curl "$A/ui"
    curl "$A/click" -d '{"selector":"visuals.open"}'

### `POST $A/act` (Play; untagged controls need Full)

`{"selector", "action", "value"?, "to"?}`, acting like the mouse and keyboard:
`click`; `set` a checkbox (true or false), select (a listed value), slider or
number (in range) or text input; `choose` (click a menu button, then the item
whose label or selector is `value`); `type` (append text); `key` (Full only;
a combination the app handles, such as `"Space"` or `"Ctrl+Z"`; the selector
is optional and must not be a numbered repeat; library edits such as Delete
and paste answer only real key presses); `drag` (onto the selector in `to`, through the app's own drop
handlers, for example a library row onto a deck or a playlist). Answers the
control read back. There is no `confirm` here: a button that asks you first asks
on screen, and one that does not acts at once. Read-only fields (feed addresses, reports) are listed
without their value; other values are cut at 200 characters.

    curl "$A/act" -d '{"selector":"pref-pads","action":"set","value":false}'

Search tracks, playlists and settings with Ctrl+K at Full. Then read `/ui` for
the rows (`quick-list-<key>`, `quick-setting-<key>`) and click one, or send
`ArrowRight` to change the filter and `Enter` to open the selected row.

    curl "$A/act" -d '{"action":"key","value":"Ctrl+K"}'
    curl "$A/act" -d '{"selector":"quick-find","action":"set","value":"key lock"}'

To filter the playlists of pane 1 in place, set `list-search-0`. With fewer than
13 playlists, click `show-list-search-0` first. `/ui` then lists only the
matches, each with its source: `Openers · Alex`.
Send `ArrowDown`, `Enter` or `Escape` to the field, or click a row.

    curl "$A/act" -d '{"selector":"list-search-0","action":"set","value":"openers"}'
    curl "$A/act" -d '{"selector":"list-search-0","action":"key","value":"Enter"}'

To scroll pane 1 to a source of playlists, click its button at Play:
`library.1.source.mine`, `.rekordbox`, `.beatport`, `.folders` or a
person by role, such as `.dj-2`. If it did not fit, click
`library.1.source.more` first.

    curl "$A/act" -d '{"selector":"library.1.source.rekordbox","action":"click"}'

### `GET $A/room` (Watch)

Role, online, people (role, name, access, live, connected), listeners
waiting to play (`requests`), room settings, leader, any clock handover in
progress, `share_library`, and whether the room ended. At Full, also
`invite`: the room `code`, `dj_link` (for the website or another Selecta) and
`desktop_link`.

    curl $A/room

### `POST $A/room/host` (Full)

Starts a private room from offline practice, with empty decks, then applies
the settings below. `name` is the DJ name shown in the room (required, up to
28 characters). Answers the room read back, `confirmed`, and any field the
room has not confirmed yet in `unconfirmed`. Allow about 35 seconds. If
`unconfirmed` holds `live`, the room is open but nothing else was applied:
send the settings again with `/room/settings` once it reads live.

    curl $A/room/host -d '{"name":"Home","share_library":true,"open_control":true}'

### `POST $A/room/settings` (Full)

Any of: `open_control` (every DJ controls every deck), `auto_approve`
(accept listeners' requests to play), `requests`, `reactions`,
`share_library` (every admitted DJ can browse, preview and load your
shareable library; private tracks stay private; resets for each new room),
`public` (`false` unlists; a name lists the room publicly; rooms stay
private when the field is absent), and `tint` (`#rrggbb`) for the flash of
each room control changed. Unknown fields are refused. Answers like
`/room/host`.

    curl $A/room/settings -d '{"share_library":true}'

### `POST $A/room/person` (Full)

`{"target": "dj-2", "action": ...}` with one of `admit` or `deny` (a
listener's request to play), `decks_on` or `decks_off` (that DJ controls
every deck), `moderator`, `member`, `remove`, `owner` (hand the room over),
or `lead` (offer the room clock; they accept on their side). To trust a DJ
for future rooms, use `/sharing`. A removal changes the room code. `member`,
`remove` and `owner` need `"confirm": true`, as the app asks first.

    curl $A/room/person -d '{"target":"dj-2","action":"owner","confirm":true}'

### `POST $A/room/leave` (Full)

Leaves the room. `{"close": true}` first ends it for everyone (owner or
leader only). An open automatic recording is saved. One the DJ started is
refused unless forced, and then saved too. Like the window, it is refused while
a deck plays or while this desk leads others; `{"force": true}` leaves
anyway and should only be sent when the DJ asked.

    curl $A/room/leave -d '{}'

### `GET $A/sharing` (Full)

The sharing `rules`, trusted `friends`, the DJs in the room with their
verified `device`, and `room_share`.

    curl $A/sharing

### `POST $A/sharing` (Full)

`{"rules"?, "friends"?, "confirm"?}` saves like
the Sharing panel's Save; a `friends` list that drops a saved friend or
their trust needs `"confirm": true`. It answers the result read back. To trust a DJ,
add `{"device": ..., "name": ..., "trusted": true}` from `people` to
`friends`; to share the whole library automatically, add a rule such as
`{"scope": "all", "audience": "trusted", "browse": true, "preview": true,
"dj": true}`. An open Sharing panel shows the change.

### `GET $A/playlists?key=` (Watch)

Every playlist: `key`, `name`, `folder`, number of `tracks`, `private` and
`linked` (owned by Rekordbox or another library, so not editable here). With
`key`, also its `rows`: `position` (from 1), `id`, `title`, `artist` and
`local` (false for a streaming row or a missing file). Never file paths.

    curl "$A/playlists"

### `POST $A/playlists` (Full)

`{"action": ...}`, answered with the playlist read back. The library on
screen follows at once.

- `import`: `path`, a full path on a drive of this PC to an M3U, M3U8,
  Rekordbox XML or `.selecta` file, and `name` when the file holds several.
  It becomes a private playlist, as in the app. Every track must already be
  in the library; add its folder first with `POST /do`
  `{"cmd": "import", "path": "C:\\Music\\New", "nested": true}`.
- `create`: `name`, `ids`. `rename`: `key`, `name`.
- `add`: `key`, `ids`, `position` (absent adds at the end),
  `allow_duplicates`.
- `move`: `key`, `id`, `from`, `to`. The `id` must be at `from`.
- `remove`: `key`, `rows` as `[{"position": 3, "id": "..."}]`, `confirm`.
- `delete`: `key`, `confirm`.

  curl $A/playlists -d '{"action":"import","path":"C:\\Sets\\Friday.m3u8"}'

### `POST $A/record` (Full)

`{"action": "start", "replay"?, "wav"?}` records this desk; both formats are
on unless you turn one off, and outside inputs record as WAV only.
`{"action": "stop", "confirm": true}` saves it and answers its name, or null
for an automatic recording that never had a sound. Both work solo and in a room.

    curl $A/record -d '{"action":"stop","confirm":true}'

### `GET $A/dialog` (Watch)

The dialog on top: `open`, `kind` (`windows` for the close question, file
pickers and other Windows dialogs, `app` for Selecta's own), `title`,
`buttons`, and at Full its `text`. While a Windows dialog blocks the window,
`/ui` and the other window routes say so. A sign-in shows only its title.

    curl $A/dialog

### `POST $A/dialog` (Full)

`{"button": "Cancel", "title"?, "confirm"?}` presses the button with that
label. Any answer that goes ahead (not Cancel, Close, No, Back, Later, Keep
or Stay) needs `"confirm": true`. So do the few that sound harmless but
change something: **Keep BPM** and **Keep grid** in the track editor,
**Cancel** while a room code is being created, and **Keep in tray**. The
answer comes once a Windows dialog has closed. If it stays open, the request
fails and says so. With `title`, a different dialog is
refused. Sign-ins are never answered.

    curl $A/dialog -d '{"button":"Cancel"}'

### `POST $A/quit` (Full)

Closes Selecta the ordinary way, saving the recording and preferences,
without the question on screen. If a recording the DJ started is running, a deck is
playing a track or an outside input, the microphone is on, you are in a
room, this PC keeps the room in time, OBS is playing the feed or an import
is running, it is refused with that list until `"confirm": true`. The address stops answering once Selecta has closed.

    curl $A/quit -d '{}'

### `POST $A/access` (Watch)

`{"level": "off" | "watch" | "play"}` lowers this agent's own access, and is
remembered like a choice in the app. Raising it is refused: the DJ chooses
that. Off ends this address.

### `GET $A/settings` (Watch)

Every preference by stable key: `key`, `label`, `section`, `type` (`bool`,
`integer`, `number`, `choice`, `object`), `min`/`max` or `values`, the
`level` it needs and its `value`. Desk keys: deck preferences (`sync`,
`lock`, `remember`, `smart_load`, `studio`, `analysis_bpm` at Play), the live-set safety
rails `live_eject` and `confirm_close`, `keep_in_tray`,
`tray_ask`, `start_with_windows`, `stem_cache`,
`speakers`, `audio_outputs`, `obs.output`, `previews`, `updates`, `usage_analytics` and,
in testing builds, `feature.<name>` (Full). Window keys, `view.mode`,
`view.preset` (not `review`, which opens with a recording) and
`view.<layout key>` (deck count, colours, zoom, wave height, which controls
show, and so on; Play, except `view.agentMoves`, Full), come from the window
while it is open. Keys, labels and sections are the ones the Settings page
and its search use (`src/settings-registry.json`); `note` appears only where
an agent needs more than the label. `refused` names keys that are never
offered and why.

`analysis_bpm` sets the range for new measurements. Send both `min` and `max`
as whole numbers from 30 to 360. Set either field to `null` to remove that
limit. Existing grids and playing decks stay as they are.

    curl $A/settings

### `POST $A/settings` (Play or Full by key)

`{"key": value, ..., "confirm"?: true, "tint"?: "#rrggbb"}`. Every value is
checked first; one refused or invalid key changes nothing. Window keys apply
together, in one step, to the preset and page named in the same request,
through the same state as the menus, with the Layout panel's rules (locked
sizes stay put). Desk keys then go one by one
through the command the app's control sends, so its rules hold; if one still
fails (a device that will not open), the error names the keys already
changed. Lowering `stem_cache` deletes prepared stems, and `audio_outputs`
swaps the live device: both need `confirm`, as does turning `obs.output` off.
Leave the microphone out of `audio_outputs`: only the DJ chooses one or turns
it on, at every level. An agent may turn it off with `local_audio`. Voice chat
between DJs is private: an agent may press **Mute**, **Deafen** and **Leave**
(`voice-mute`, `voice-deafen`, `voice-leave` in `GET /ui`), never join, unmute,
talk or change its settings. Answers the changed keys read back. A changed control on
screen flashes.

    curl $A/settings -d '{"sync":true,"view.zoom":16}'

With Full access, use `record.minimumBars` for the [set tracklist](manual.md#what-counts-as-a-play-in-a-set) threshold. Use a whole number from 0 (any time on Master) through 16. The default is 1. `record.review` controls the prompt after a set ends. Both settings belong to the current profile and require an open window.

    curl $A/settings -d '{"record.minimumBars":2,"record.review":true}'

### `GET $A/library?q=&limit=` (Watch)

Matching tracks with id, title, artist, key, BPM, `has_grid` and `private`.
A BPM of `null`, here and in `GET /state`, means nobody knows it yet.
Never file paths. `limit` defaults to 25, at most 200.

    curl "$A/library?q=sunrise&limit=5"

### `GET $A/track/{id}` (Watch)

The track's details, grid marks and cues (hot cues, local and imported).
Add `?analysis=1` for the measured grid and suggested cues; this works only
while the track is loaded on a deck and never saves anything.

    curl "$A/track/<id>?analysis=1"

### `GET $A/events?after=&wait_ms=` (Watch)

What changed, yours and the human's, oldest first: `seq`, `ms`, `who`
(`agent`, `mouse`, `keyboard`, `touch`, `pen`, `midi`; `human` for a change
from the window), then either a control (`op`, `deck`, `value`) or a
setting, sharing or room change (`cmd` such as `deck_setting`, `manage`,
`sharing` or `view`, `what` such as the setting or action, and a short
`value`). Invite codes and tokens are never copied.
Pass the last `seq` you saw as `after`; `wait_ms` (up to 30000) waits for the
next change. `missed: true` means older events dropped out of the 1024-event
history.

    curl "$A/events?after=0&wait_ms=5000"

### `POST $A/wait` (Watch)

Wait up to `timeout_ms` (at most 60000) for one of:
`{"deck_ready": {"deck": 1}}`, `{"deck_at": {"deck": 1, "bar": 17}}` (or
`"beat"`, or `"pos"` in seconds), `{"stems_ready": {"deck": 1}}`,
`{"frame": 4800000}`. Answers `met` and a short deck excerpt.

    curl -X POST $A/wait -d '{"until":{"deck_ready":{"deck":1}},"timeout_ms":10000}'

### `POST $A/load` (Play)

`{"id": "<id>", "deck": 2}` loads onto deck 2; without `deck`, the first free
deck. Answers `deck` and `rev`; then wait for `deck_ready`.

    curl -X POST $A/load -d '{"id":"<id>"}'

### `POST $A/do` (Play)

`{"actions": [...], "tint": "#rrggbb"}`. Each action is an engine change
(`{"op": "fader", "side": 0, "value": 0.6}`; see `/controls`; `id` and `rev`
are filled in) or one of these named commands: `phones` (`cue`, `master`,
`sample`, `blend`, `level`), `midi_view` (quantize per deck), `dual`. At
Full, any app command as the window sends it (`{"cmd": "playlist",
"action": "create", ...}`; see [Agent coverage](Agent-coverage.md)), plus
grid edits and deck handoff; each answers its own result. A request that
deletes data (an action, key or command with a word starting with delete,
remove, clear, forget, trash, unbind or unlink) or ends or replaces something in use (listed in
[Agent coverage](Agent-coverage.md)) needs `"confirm": true`. Leaving or
closing a room goes through `POST /room/leave` and its checks; `offline` and
`close_room` here are refused. Sign-in, the agent's own access, native file
dialogs and the window's own drawing commands are refused at every level. The whole list is checked first: if any
action would be refused, nothing happens. Then actions run in order and stop
at the first failure. Each result says `accepted` with the value read back,
or why not. `tint` colours the flash; the default is the app's accent colour.

`unload` ejects a paused deck, solo or in a room. In a room only the DJ who
holds the deck can eject it. `value: 1` ejects a playing deck when
`live_eject` is on and no other DJ is here. A clock running an earlier version of
Selecta refuses.

    curl -X POST $A/do -d '{"actions":[{"op":"play","side":0},{"op":"fader","side":0,"value":0.8}]}'

## Coverage

[Agent coverage](Agent-coverage.md) lists every command Selecta answers as a
route, a selector, a Full command, a window control, the window's own
drawing, or a refusal with its reason. Tests fail when a new command is added
without a row, and when a row's claim does not hold. `room.*` and `host.*`
selectors need Full, like the room routes.

With `keep_in_tray` on, closing the window (`window-close`) asks first. At
Full, `GET /ui` then lists `tray-keep`, `tray-quit`, `tray-cancel` and, when
nothing is active, `tray-silence`. If something starts while the prompt is
open, answering it asks again and names what is active now. **Keep in tray**
closes the window, so `POST /dialog` needs `confirm` for it. `POST /quit`
skips the question and never leaves the tray icon. Agent control is off while
Selecta is in the tray.

Library sharing answers the other DJs only while the Selecta window is open
(minimized is fine). Keep it open while you host.

## What you see

Each accepted change flashes the outline of its control for under a second,
the same outline MIDI Learn draws. A load or a seek flashes the deck's track
header. A setting changed by key flashes its control when it is on screen
(deck preferences, stems, updates, layout switches). Open dialogs follow:
Agent control, Updates, usage analytics, Sharing and Audio outputs read the
value again when a setting or room changes. These have no flash: Beat FX, the output stage and master EQ, sampler
pads and volume, slip and reverse, stem moves (`split`) and stem masks
(`parts`, shown on the header), and headphone level. Nothing else on screen
changes, and the desk looks exactly as before when no agent is acting.

## Not there yet

- Scheduling on the musical clock (for example "fade over 8 bars from bar 33").
- Settings by key for MIDI controller options, recording folder and
  format, headset and room defaults: reach them with `POST /do`
  or `POST /act` at Full.
- `/events` reports a window layout change only when an agent made it.
- An engine-level event tap and a recording tag that marks agent changes in
  takes. Today `/events` is recorded at the desk: it sees every control change
  that passes through the desk (screen, MIDI, pads, agents) but not headphone
  changes, changes made by a room partner, grid edits from the editor, the
  engine's own changes (track ready, end of track) or what the recorder writes.
