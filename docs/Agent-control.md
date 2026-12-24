# Agent control

AI agents on this computer can operate Selecta: read the decks and the
library, load tracks, and work the controls. Every change an agent makes goes
through the same path as a mouse or MIDI change, so the usual rules apply (you
can't load onto a playing deck, private tracks stay private in a room, and so
on). When an agent changes a mapped mixer or deck control, its outline flashes on
the desk, so you always see what changed. You can still move anything
yourself at any time. Agents never lock a control.

## Turning it on

Available in desktop builds. Access starts off each time Selecta opens.

Open **Audio outputs → OBS → Agent control** and pick an access level:

| Level | What an agent can do                                          |
| ----- | ------------------------------------------------------------- |
| Off   | Nothing. No port is open. This is the default at every start. |
| Watch | Read state, controls, library, visuals, buttons and events.   |
| Play  | Watch, plus load tracks, move controls, switch visuals and activate supported buttons. |

The live control API cannot edit the library. For private playlists, use
[SelectaTool playlist ingest](Local%20tool.md#add-files-and-provider-references-to-a-private-playlist)
with the desktop closed for the write. It needs no live control permissions.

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
issues a new token, so the agent you gave the old address to is shut out.
Switching to Off closes the port and also issues a new token.

The server answers only on 127.0.0.1, only for the token path, and only when
the `Host` header is that exact address. Requests above the current level get
`403` with a message naming the level to choose. At most 64 actions per
`/do` and about 50 requests a second; beyond that, `429`.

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
ready, playing, position, bar/beat/phrase from the grid, BPM, speed, sync,
leader and master, key lock, loop, mixer (trim, EQ, colour, fader, assign,
part EQ, headphone cue), stems, time and bars to the drop, level. Then the
crossfader, master, Color FX, Beat FX, output stage, headphones, levels,
recording, room and the agent's own level.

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

### `POST $A/scene` (Play)

Use a saved layout name from the inventory. The venue is `simple` for Full
frame or `orbit` for Orbit UVs. Preview prepares the draft without changing
Program. Take publishes the named layout and persists Program. Both start
local Stage if needed and stop automatic switching. They leave the editor
closed if it was closed. Window capture requires a manual Take.
Supply the revision from the last read to reject intervening changes.

    curl "$A/visuals"
    curl "$A/scene" -d '{"action":"preview","venue":"simple","name":"prism"}'
    curl "$A/scene" -d '{"action":"take","venue":"simple","name":"prism","fadeMs":500}'
    curl "$A/visuals"

### `GET $A/ui` (Watch)

Lists currently available button selectors with disabled and pressed states.
A modal limits the list to the modal. New buttons opt in with a unique
`data-agent` name. Selectors have no access to arbitrary page text or scripts.

### `POST $A/click` (Play)

Use one exact selector from the most recent UI read. Missing, ambiguous,
hidden or disabled controls fail. A click acknowledges dispatch. Read back
the relevant state to check its effect. Prefer a dedicated command when one
exists. App commands run one at a time and time out after five seconds.
Check state before retrying a timed-out request.

    curl "$A/ui"
    curl "$A/click" -d '{"selector":"visuals.open"}'

### `GET $A/library?q=&limit=` (Watch)

Matching tracks with id, title, artist, key, BPM, `has_grid` and `private`.
Never file paths. `limit` defaults to 25, at most 200.

    curl "$A/library?q=sunrise&limit=5"

### `GET $A/track/{id}` (Watch)

The track's details, grid marks and cues (hot cues, local and imported).
Add `?analysis=1` for the measured grid and suggested cues; this works only
while the track is loaded on a deck and never saves anything.

    curl "$A/track/<id>?analysis=1"

### `GET $A/events?after=&wait_ms=` (Watch)

What changed, yours and the human's, oldest first: `seq`, `ms`, `who`
(`agent`, `mouse`, `keyboard`, `touch`, `pen`, `midi`), `op`, `deck`, `value`.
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
`sample`, `blend`, `level`), `midi_view` (quantize per deck), `dual`.
Everything else is refused by name, including anything that saves library
data or touches devices, MIDI mapping, updates, accounts, rooms or feature
flags. The whole list is checked against a copy of the decks first: if any
action would be refused, nothing happens. Then actions run in order and stop
at the first failure. Each result says `accepted` with the value read back,
or why not. `tint` colours the flash; the default is the app's accent colour.

    curl -X POST $A/do -d '{"actions":[{"op":"play","side":0},{"op":"fader","side":0,"value":0.8}]}'

## What you see

Each accepted change flashes the outline of its control for under a second,
the same outline MIDI Learn draws. A load or a seek flashes the deck's track
header. These have no flash: Beat FX, the output stage and master EQ, sampler
pads and volume, slip and reverse, stem moves (`split`) and stem masks
(`parts`, shown on the header), and headphone level. Nothing else on screen
changes, and the desk looks exactly as before when no agent is acting.

## Not there yet

- Scheduling on the musical clock (for example "fade over 8 bars from bar 33").
- An MCP server wrapping these endpoints.
- Library writes (cues, grids, playlists): the Play + edit library level.
- An engine-level event tap and a recording tag that marks agent changes in
  takes. Today `/events` is recorded at the desk: it sees every control change
  that passes through the desk (screen, MIDI, pads, agents) but not headphone
  changes, changes made by a room partner, grid edits from the editor, the
  engine's own changes (track ready, end of track) or what the recorder writes.
