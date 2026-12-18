# Use your set history

Run **SelectaTool.exe** beside **Selecta.exe**. It reads only this portable library, its demo crate and its local recordings. It has no live transport commands or network listener. A local agent can use the same commands you run in PowerShell.

## Which part of the double was on the master?

From the extracted Selecta folder, try the bundled example.

~~~powershell
.\SelectaTool.exe history
$m = .\SelectaTool.exe overlaps example | ConvertFrom-Json
$m.doubles | Format-Table start,end,decks
$m.doubles[0].sections[0].sources | ConvertTo-Json -Depth 6
.\SelectaTool.exe moves example
.\SelectaTool.exe inspect example 2118621
~~~

Both entries use decks 1 and 2. The first runs for eight bars. Deck 2 drops out for four and returns for four. Its 16 bars of private preview are absent from the overlaps. **Recordings → Review** opens the same performance in the app. Use **Favorite here** at each moment you want to remember. Use **Notes** to write what worked, edit a note or jump to another moment. Changing your notes or favorites leaves the original performance untouched.

Press **Record** to keep replay data and your stereo mix. You can disable the WAV under **Session → Recording settings**. Replace `example` with a name from `history`. The history lists finished recordings and reports unfinished ones separately. A finished WAV-only recording has no control timeline to query.

| Command | What you can learn |
| --- | --- |
| `tracks [search terms]` | Titles, artists, exact edit IDs, keys, grid, cues and separate local and linked play counts for available edits |
| `playlists` | Native playlists and read-only imported lists with their keys and ordered edit IDs |
| `history` | Recording names, local recorder and room timing, duration, notes and favorites |
| `overlaps RECORDING` | Each deck's measured entries and every pair of overlapping edits with positions on both grids |
| `moves RECORDING` | Who changed each control, when, and which revision was loaded |
| `inspect RECORDING FRAME` | Actual mixer state, last displayed state if captured, measured row, headphone state and last move |

Times use the recording’s 48,000 frames per second. The first frame is 0. Ends are exclusive. Each pair starts when both channels have measured output after their faders with the master open. Measurements use blocks up to 10 ms long, split on controls, loop wraps and track ends. Four audible decks give six pairs. A beat jump or loop inside an overlap starts another source section. Each source has the first and next positions, the saved grid, speed, bar and beat, and beat offset from its drop. The first downbeat is bar 1, beat 1. The pickup before bar 1 is bar −1. Bars help locate phrases. You decide which combinations sounded good.

Top-level deck numbers are 1 to 4. In the raw inspection data, arrays and internal side indices start at 0. Deck peaks in the raw row use a, b, c and d in order. A newly imported title can differ from the title used during the set. The full SHA-256 identifies the exact edit. The data can describe what left each app. It cannot confirm what arrived at a listener.

## Whose track came in?

For a recording from **Create room** or **Join**, the `overlaps`, `moves` and `inspect` responses include the saved `room` details. Look up a move's `who` in `room.people` to see the DJ's name. Add `room.origin` to a local frame to compare the same instant across different recordings of the set.

`overlaps` uses the title and artist saved at the time, including edits you heard from a friend. An edit can appear in the history even when you have no local copy. Use `tracks` to check which exact edits are available for a playlist. Hearing an edit in a room does not add it to your collection.

## Make a playlist from a pair

Ask an agent to show the proposed order before applying it. You can preview changes with the app open. Close this copy of Selecta before applying them. This keeps a running desktop from saving an older order over your change.

~~~powershell
$pair = (.\SelectaTool.exe overlaps example | ConvertFrom-Json).doubles[0]
$edits = $pair.ids
$preview = .\SelectaTool.exe playlist create "Another pass" @edits | ConvertFrom-Json
$preview.after
~~~

After checking the name and IDs, run the same operation with the code from that preview.

~~~powershell
.\SelectaTool.exe playlist --apply $preview.preview create "Another pass" @edits
.\SelectaTool.exe playlists
~~~

Apply runs only when the command and playlist contents still match the preview. If another edit intervened, request a new preview. The desktop picks up the order on its next launch. A copy of a linked list includes only its available edits. You can change the copy independently. Removing a playlist leaves its tracks, cues and recordings alone.

| After `playlist` | Result |
| --- | --- |
| `create NAME [ID ...]` | Make a native list in the supplied order |
| `copy KEY NAME` | Make a native copy of an imported or native list |
| `rename KEY NAME` | Rename a native list |
| `add KEY ID` | Append an edit if absent |
| `remove KEY ID` | Remove all occurrences of that edit |
| `move KEY FROM TO` | Move one entry using positions starting at 1 |
| `replace KEY [ID ...]` | Replace the entire order, or clear it with no IDs |
| `delete KEY` | Delete the native list |

For a large list, send a single UTF-8 JSON request on standard input to `playlist json`. For example, use `{"action":"replace","key":"mine-…","ids":["…","…"]}` with real list and track IDs. To apply it, send the same request to `playlist --apply PREVIEW json`. Use `include`, `exclude` and `duplicate` in JSON for add, remove and copy. Other action names match the table.

A successful command prints one JSON object on stdout with schema 1 and exits 0. Errors go to stderr and exit 1. Keep the results local unless you choose to share them. They can include personal listening history and notes.
