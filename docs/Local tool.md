# Use your set history

Run **SelectaTool.exe** beside **Selecta.exe**. Run `SelectaTool help` for library and recording commands. To connect an agent, choose **Settings → Privacy → Agent control** and start with **Watch**. Set the client's stdio command to the full path of **SelectaTool.exe** with the argument `mcp`.

```powershell
./SelectaTool help mcp
./SelectaTool help mcp load_track
./SelectaTool help midi
```

Help works with Selecta closed. To connect to a candidate, add `--profile` and the data folder printed by the first-run launcher after `mcp`.

## Take a playlist to another computer

Right-click a playlist and choose **Export playlist**. Leave **Include audio files** and **Include analysis** on for an offline set. Turn off audio if both computers have the same recordings. Turn off both for just the ordered track list and its metadata. Provider links stay as links. Check the export summary for missing files before you leave.

On the other computer, drop the .selecta file onto Playlists or use **Import playlist**. Check the counts and choose **Import privately**. Selecta copies bundled recordings into its local data folder and keeps existing edits. A repeated track appears in the same positions but uses one audio file. To reconnect missing tracks, add the exact recordings to your music library and import the package again to apply any included analysis.

A package is a ZIP archive containing playlist.json and any selected local recordings. Anyone with the package can read it. Transfer it privately.

## Import one playlist in the desktop app

Click **Import playlist** beside **Playlists**, or drop one Rekordbox XML, M3U or M3U8 file onto the playlist sidebar. For an XML export with several playlists, choose one by its folder and name. Check the local and reference counts, then click **Import privately**. The new playlist opens in file order, including repeated entries.

Selecta matches local paths against music already in your library. If entries are unresolved, add their music folder or correct the paths, then reopen the file. No partial playlist is saved. M3U files must use UTF-8. Relative paths start in the playlist file's folder. Files over 64 MiB are unsupported.

SoundCloud and Beatport track IDs stay as references. No music is downloaded. This copies the playlist only. It leaves the linked library and cue settings alone. Importing the same private list again opens the existing copy. Different contents under the same name get a numbered copy.

## Link a provider reference to a recording

Double-click a SoundCloud or Beatport reference, drag it onto a deck, or right-click and choose **Link local audio**. If the same reference appears more than once, check the playlist and row number. **Choose local file** replaces just that row in the selected editable playlist. Sharing settings stay unchanged. Your other playlists and live decks stay unchanged. Load the linked track when you are ready.

For Beatport links, choose **Sign in to Beatport** right in the track dialog. Once signed in, choose **Download track** if available for your account. You can also link a local copy without signing in.

**Search SoundCloud** opens a search for the artist and title in your browser. Verify the mix and use the artist’s download option if available. A streaming subscription does not supply a local audio file.

## Add files and provider references to a private playlist

Use the installed **SelectaTool.exe** beside the desktop app. Check that its help lists **ingest**. A tool in a build or portable folder targets that folder's own library. The desktop account connection, Vault and Agent control are unnecessary. This operation never contacts a provider, uploads audio or shares a playlist.

Supply UTF-8 JSON on stdin. Each item is either an absolute audio path or a provider name and a decimal track ID string. Provider titles and artists are optional. Selecta shows references as unavailable until you supply audio separately. Adding a reference does not link it to a similar title.

~~~powershell
$tool = Join-Path $env:LOCALAPPDATA 'Programs\Selecta\SelectaTool.exe'
$OutputEncoding = [Text.UTF8Encoding]::new($false)
$request = @{
  name = 'Example private playlist'
  items = @(
    @{ path = 'D:\Music\My track.wav' }
    @{ provider = 'soundcloud'; id = '123456789'; title = 'Example' }
    @{ provider = 'beatport'; id = '12345678' }
  )
} | ConvertTo-Json -Depth 5 -Compress
$plan = $request | & $tool playlist ingest | ConvertFrom-Json
if ($LASTEXITCODE -ne 0 -or !$plan.ready -or $plan.profile -ne 'installed') {
  $plan.issues
  throw 'Check the library and every input before applying.'
}
$plan.rows
$plan.after
~~~

Check the order and close Selecta before applying. A changed collection or different input requires a new preview.

~~~powershell
$saved = $request | & $tool playlist --apply $plan.preview ingest | ConvertFrom-Json
if ($LASTEXITCODE -ne 0 -or !$saved.verified) { throw 'Check the playlist before retrying.' }
(& $tool playlists | ConvertFrom-Json).native | Where-Object key -EQ $saved.key
~~~

A batch accepts 1 to 1,000 items. Selecta creates a private playlist or appends to a uniquely named private personal playlist. It refuses public lists, synced lists and the play queue. Existing positions stay intact. Repeat files match by content and references match by provider and ID. Retrying with a fresh preview skips duplicates. A missing file or ambiguous edit blocks the batch. The returned positions count from 1. Applying saves through the desktop collection writer and reads the saved order back before reporting success.

## Which part of the double was on the master?

Run these commands beside the app after saving a recording with replay enabled.

~~~powershell
$history = .\SelectaTool.exe history | ConvertFrom-Json
$name = $history.takes[0].take
$m = .\SelectaTool.exe overlaps $name | ConvertFrom-Json
$m.doubles | Format-Table start,end,decks
$m.doubles[0].sections[0].sources | ConvertTo-Json -Depth 6
.\SelectaTool.exe moves $name
.\SelectaTool.exe inspect $name $m.doubles[0].start
~~~


Press **Record** to keep replay data and your stereo mix. You can disable the WAV under **Session → Recording settings**. Set `$name` to another recording from history to inspect it instead. The history lists finished recordings and reports unfinished ones separately. A finished WAV-only recording has no control timeline to query.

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

For a recording from **Start room** or **Join**, the `overlaps`, `moves` and `inspect` responses include the saved `room` details. Look up a move's `who` in `room.people` to see the DJ's name. Add `room.origin` to a local frame to compare the same instant across different recordings of the set.

`overlaps` uses the title and artist saved at the time, including edits you heard from a friend. An edit can appear in the history even when you have no local copy. Use `tracks` to check which exact edits are available for a playlist. Hearing an edit in a room does not add it to your collection.

## Make a playlist from a pair

Ask an agent to show the proposed order before applying it. You can preview changes with the app open. Close this copy of Selecta before applying them. This keeps a running desktop from saving an older order over your change.

~~~powershell
$pair = (.\SelectaTool.exe overlaps $name | ConvertFrom-Json).doubles[0]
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

## Make older recordings smaller

Selecta packs new recordings by itself. For those of 0.8.8 and earlier, quit Selecta and name the Data folder:

~~~powershell
./SelectaTool pack $data
./SelectaTool pack --apply $data
~~~

The first line changes nothing. It lists each recording with its size and about how large it will be, and what it would skip. The second packs one recording at a time: it writes smaller copies next to the originals, reads them back and compares every sample and every line. Only then do the originals go. You can stop it at any time and start it again. A recording with an unknown file or a missing part stays as it is and is named under **skipped**. Selecta 0.8.8 and earlier can’t play or review a packed recording. Any other player opens its **master.flac**.
