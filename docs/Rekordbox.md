# Play from your Rekordbox library

Open **Selecta** from Start. Your tracks and playlists should appear without an export. Select a track and press **1**, **2**, **3** or **4** to load it. Wait for the waveform, then press Play.

## Choose the collection

```mermaid
flowchart TD
    A[Open the installed app] --> B{Previous choice?}
    B -->|Yes| C[Reopen the saved source]
    B -->|No| D{Local collection found?}
    D -->|Yes| C
    D -->|Only an XML export| C
    D -->|Neither| E[Add music folders or choose a collection]
    C --> F[Browse playlists]
    E --> F
    F --> G[Load and check the exact edit]
    G --> H[Play or set a local cue]
```

- **Automatic** looks first in `%APPDATA%\Pioneer\rekordbox\master.db`, then under `%APPDATA%\AlphaTheta\rekordbox`. With no database it can use a recognized collection XML in a standard location. Merely finding the program does not supply any music.
- **Custom** lives under **Library → Rekordbox**. Use **Choose a different source** if already connected. Pick **Choose database**, **Choose XML file** or **Use installed library**. A saved choice has priority on the next launch. Switching sources replaces the lists and cues shown from the other library. Local playlists and your own marks stay here.
- **Portable** keeps its settings beside the app. Open **Library** to add a different collection.
- **Without Rekordbox**, choose [Library → Music folders](Connections.md#find-music-on-this-computer) to follow local folders, or **Import folders & playlists** to copy M3U playlists.

## Can I add to a linked playlist?

Drag a track from a deck or library pane directly onto a playlist name to add it at the end. Drop between two tracks to place it there. A **+** marks additions in Selecta. You can move these rows or right-click one and choose **Remove local addition**. No changes go back to Rekordbox.

When that same playlist refreshes, an inserted track follows the original row you dropped it beside. If that row disappears, the addition goes to the end. An addition dropped on the name stays at the end. Repeated tracks remain separate.

Additions belong to that source file and playlist. A different database or export can have a playlist with the same name. Its rows stay separate. If you plan to delete the playlist, switch exports or rearrange the original rows, choose **Copy to my playlists** first. The independent copy includes your additions and the available original tracks.

## What stays current?

The app reads a temporary copy of the database and saves a local index of names, playlists, paths, counts, tempo and cues. Browsing does not copy or decode every track. Loading an edit, preparing a sample or copying a whole list can require reading the corresponding files. A local copy of a playlist preserves its order and repeats. It still needs the original audio files.

**Check for changes** looks for saved database changes on startup and about once a minute while the window is visible and the decks, recorder and review are idle. Turn it off to stay on your last snapshot. Use **Refresh** to read changes now, including after reconnecting a music drive. For XML, export again to the same file. **Check for changes** looks at that file on startup.

Your changes stay in this app. If both libraries set the same pad, your cue wins here. Cues and loops keep their Rekordbox color until you choose one here. An XML export writes the same green on a green cue and on one without a color, so both keep Selecta’s colors. Use the flag on the deck to see, hide or restore an imported mark. Removing your local pad reveals the source cue unless you hid it. See [how cues and plays combine](Library-and-pads.md#how-does-a-library-refresh-work).

## What might be missing?

A Beatport entry can use a local recording. The app checks track details, compares plausible copies and prefers the best matching file by default. [Music folders](Connections.md#find-music-on-this-computer) explains when it asks you to choose. The playlist keeps its order and repeated entries. Compatible cues from a service row stay available alongside those on the local edit.

Load a missing Beatport row like any other track. If Selecta can’t download it, [Library → Beatport](Connections.md#use-a-beatport-track) opens at that track with the reason. If two edits could match, the app waits for your choice. Other unavailable service entries stay visible. A recording still needs its exact original audio for replay.

Smart playlists show saved entries only. A readable analysis file supplies the beat positions. Selecta playback uses a straight 4/4 grid. Check changing tempos in **Edit track → Grid**. If a source is busy, wait until it finishes saving and choose **Refresh**. You can also choose a collection XML or use local folders.

### Timing and linked cues

When Selecta verifies the same beat across separate sections of the audio, it can apply the measurement on a paused first load. The waveform stays available. **Preview original** in **Edit track → Grid** lets you check the previous timing and save it again. Manual grid choices take priority.

A cue within 5 ms of a beat in the linked library’s timing file can follow that beat onto a corrected grid. Both ends of a loop have to qualify. Selecta compares the beat phase and counts beats from the original timeline, so a small tempo difference can also be corrected later in the track. A difference over 2% in tempo, a missing or unusable beat table, or a deliberately offbeat cue leaves the source times in place. A half-time or double-time change needs separate review. The editor offers original cue times and alignment when they differ. Refreshing starts from the original points each time. Nothing is written to Rekordbox.

If the grid was already corrected in an earlier version of Selecta, **Refresh** the linked collection to read its beat positions. Open **Edit track → Grid**. When there are eligible cues, **Align … to grid** previews the changes. Check one near the start and one late in the track before saving. **Restore Rekordbox times** returns those points to the imported times.

To investigate different BPM values on two computers, open the editor on each and compare the audio IDs, the grid source, BPM in use and Selecta estimate. A filename alone cannot identify an edit. Check for manual timing, older measurements, different files, or different application builds. A range preference can halve or double an estimate. It cannot turn 112 BPM into 172 BPM by itself.
