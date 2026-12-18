# Play from your Rekordbox library

Open **Selecta** from Start. Your tracks and playlists should appear without an export. Select a track and press **1**, **2**, **3** or **4** to load it. Wait for the waveform, then press Play. The installed app leaves the practice music and example recording out of your library.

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
- **Portable practice** opens with the original practice crate. Choose a source explicitly from **Library** to try your own collection in that copy.
- **Without Rekordbox**, choose [Library → Music folders](Connections.md#find-music-on-this-computer) to follow local folders, or **Import folders & playlists** to copy M3U playlists.

## Can I add to a linked playlist?

Drag a track from a deck or library pane directly onto a playlist name to add it at the end. Drop between two tracks to place it there. A **+** marks additions in Selecta. You can move these rows or right-click one and choose **Remove local addition**. No changes go back to Rekordbox.

When that same playlist refreshes, an inserted track follows the original row you dropped it beside. If that row disappears, the addition goes to the end. An addition dropped on the name stays at the end. Repeated tracks remain separate.

Additions belong to that source file and playlist. A different database or export can have a playlist with the same name. Its rows stay separate. If you plan to delete the playlist, switch exports or rearrange the original rows, choose **Copy to my playlists** first. The independent copy includes your additions and the available original tracks.

## What stays current?

The app reads a temporary copy of the database and saves a local index of names, playlists, paths, counts, tempo and cues. Browsing does not copy or decode every track. Loading an edit, preparing a sample or copying a whole list can require reading the corresponding files. A local copy of a playlist preserves its order and repeats. It still needs the original audio files.

**Check for changes between mixes** looks for saved database changes on startup and about once a minute while the window is visible and the decks, recorder and review are idle. Turn it off to stay on your last snapshot. Use **Refresh** to read changes now, including after reconnecting a music drive. For XML, export again to the same file. **Check for a newer export on startup** follows that file.

Your changes stay in this app. If both libraries set the same pad, your cue wins here. Use the flag on the deck to see, hide or restore an imported mark. Removing your local pad reveals the source cue unless you hid it. See [how cues and plays combine](Library-and-pads.md#how-does-a-library-refresh-work).

## What might be missing?

A Beatport entry can use a local recording. The app checks track details, compares plausible copies and prefers the best matching file by default. [Music folders](Connections.md#find-music-on-this-computer) explains when it asks you to choose. The playlist keeps its order and repeated entries. Compatible cues from a service row stay available alongside those on the local edit.

Double-click a missing Beatport row or use [Library → Beatport](Connections.md#use-a-beatport-track) to choose the recording. If two edits could match, the app waits for your choice. Other unavailable service entries stay visible. A recording still needs its exact original audio for replay.

Smart playlists show saved entries only. A readable analysis file supplies the first grid position. This player uses a straight 4/4 grid. Check unusual or changing tempos in **Grid & cues**. If a source is busy, wait for it to finish saving and choose **Refresh**. You can always choose a collection XML or use local folders.
