# Practice with your own library

**Open a crate, pick a track and keep both hands on the mix.** Each pane has its own playlists on the left and tracks on the right. Choose one pane, side by side, top and bottom, or a grid of four. Drag the dividing lines to change the space. Right-click a column heading to choose fields. Choose **Plays** and click its heading to put the most played tracks first.

Drag a track to a stopped deck, press its number for the selected row or use the row menu. A colored stripe marks a loaded track. Deck numbers match the keyboard’s number row. The existing letter shortcuts for playback still work. When a track contains a supported JPEG, PNG or WebP cover up to 2 MB, its deck shows it beside the track name if space permits, and library and playlist rows show a small copy beside the title once a row has stayed on screen for a moment. Images are read locally.

While dragging a track, use the mouse wheel over the track list or playlist sidebar. Hold near the top or bottom to scroll automatically. Move closer to the edge to speed up. Press **Escape** to cancel.

If a track is already in the destination playlist, choose **Skip** or **Add anyway**. For a batch, **Skip duplicates** keeps the new tracks. Moving a row within its playlist never adds a copy. **Remember this option** saves your choice for all playlists on this device. Change it in **Settings → Library & storage → Duplicate tracks**.

## Save the track that's playing

Drag the title, artwork or open space in the deck header. A card shows the track and artist. The deck keeps playing. You can also start from a library row in either pane.

```mermaid
flowchart TD
    A[Drag a track] --> B[Drop on a playlist name]
    A --> C[Drop at a line between tracks]
    B --> D[Add at the end]
    C --> E[Insert at the line]
    D --> F{Is the playlist linked?}
    E --> F
    F -->|Yes| G[Keep the addition here with a plus sign]
    F -->|No| H[Save the new order in your playlist]
    G --> I[Refresh the original and keep local additions]
```

- Choose the **Selecta** logo above the playlist search to jump to your playlists. If you have none yet, click **+** on the Selecta row to create one. Linked Rekordbox playlists have a blue list-and-link icon. Selecta leaves the linked XML unchanged.
- In a **Selecta** playlist, select tracks, press **Delete** and choose **Remove**. **Escape** cancels. To remove one occurrence, right-click and choose **Remove this row**. **Undo** or **Ctrl+Z** puts the removed rows back while the message shows.
- **Linked playlists** show a **+** for each track you add in Selecta. Drag those rows to reposition them or right-click and choose **Remove local addition**. Your original library stays unchanged. A row from the list itself cannot be dropped back into it, so no duplicate appears. To rearrange the original rows too, choose **Copy to my playlists** from the Rekordbox playlist menu.
- **#** shows the position in the playlist, including repeated tracks. Sorting and searching keep these numbers. Click **#** to return to playlist order. Placing a track between rows also returns that pane to playlist order and keeps its filters. Right-click the header and clear **# Position** to hide the numbers in that pane.

## Find the next track

Click the star next to a track title to add it to **Favorites**. To star several tracks, select them and right-click **Add to favorites**. Favorites are saved in this profile on this device. You'll find **Hidden** at the end of the playlist list.

Enter a tempo to see the range menu. A search for **174** starts at **±6%**. Turn it down for closer matches or use **Custom** to choose a fractional tolerance. Each pane remembers its own range when you clear the tempo. Use the filter icon if a narrow pane only has space for search.

On desktop, Selecta automatically prepares up to three local tracks based on your selection, the pointer and the current sort order, also in a room. Other DJs receive nothing until you load a track. It checks each file again before loading it. To stop these reads for the session, open **Background work** in the bottom bar and pause **Local track preloading**. You can still load tracks immediately. Room previews have their own sharing controls.

## Where do the beats and cues go?

The top row of Beat Jump page 1 jumps back or forward one beat and four beats. The second row does the same for 16 and 64. The unit is a **beat**. A jump of 16 moves four bars in 4/4. Page 2 starts at ±2, ±8, ±32 and ±128. The editor saves both sets separately. Eight modes and two pages share these pads. The [DDJ-FLX10 guide](DDJ-FLX10.md) covers the physical shortcuts and on-screen equivalents. Switching banks changes the labels without starting a track.

The first press on an empty hot cue stores the current position. Pressing a saved pad plays from that position. Hold **Shift** to jump there and keep a paused deck paused. Use the cue list for named marks, imported loops, hidden marks and changes. The deck clock uses whole seconds for mixing. The review cursor and exports still show precise times.

The stacked waves use blue for lows, orange for mids and white for highs. A small deck accent identifies the lane. Cue sits above Play in a new profile. Choose Smart Snap instead under Layout → Play and Cue. The meter beside each channel shows the signal after trim and EQ, before the fader and crossfader. You can check a quiet deck while lining up the mix. The master meter and recording timeline still follow the output. The main output and headphone cue stay visible. Choose musical key names in Layout to see **Dm** in place of **7A**.

## Cut a sample

1. Select a track and open **Decks → Sampler**. Or use **Open file**, search your library or choose a deck under **From deck** to begin near its playhead. The highlighted deck and track name show which source you picked. Use the original file on this computer. Check its tempo and first beat in **Edit track → Grid** if the lines miss the downbeat.
2. Click **In** and **Out** in turn. Drag each edge or move the selected one with the arrow buttons. Scroll over the waveform to zoom or use **−** and **+** beside the beat count. Drag either end of the small viewing window for finer zoom. Drag its middle sideways to scan, up to zoom in and down to zoom out. These controls leave In and Out in place. **Snap** moves in steps of 64, 16, 4 or 1 beat as you zoom in. Shift-drag to pan. Use **Free** between beats or **Whole file** for a short sound. A sound can last up to 128 seconds.
3. Press **Preview in cue** to listen through separate headphones. On a single output, preview only while practicing with the mix stopped and recording off.
4. Pick **1–8** or **9–16**, then a pad. Name the cut and choose **Save to pad**. Select **Sampler** on any deck and tap the pad to play. Use **Edit cut** to change it or **Clear pad** to remove it. Pressing an empty pad opens the editor. The sampler has a shared level, its own headphone cue and a **Stop all** button.

The saved cut points to that exact edit. Keep the original available when you reopen the app or listen to a replay. Cuts leave your files untouched.

A B2B room starts with empty pads. The leader or a DJ with a deck can choose **Share on pad** to send the selected sound to everyone. A private source asks for confirmation. Other DJs receive the selected audio and its pad name. Wait until it is ready, then press the pad. Keep a master WAV for later listening if the original belongs to someone else. Sampler assignments are unavailable in legacy matching-file sessions.

## Prepare parts

For an immediate split, tap the **Drums**, **Vocal** or **Inst** icon on a deck. **Bass** beside them stays dim until Studio can separate it. Hold the pointer over it to see why. By default, the desktop app starts preparing a higher-quality **Studio** split as each track loads. To prepare only when you choose, clear **Settings → Library & storage → Prepare Studio stems**, then open the arrow beside the parts and choose **Prepare track**. You can do this with the deck paused. Seek to a section first if you need it sooner.

In Studio, **Bass** works by itself and **Inst** is the instruments without it. Elsewhere Inst holds the bass too, and that includes a deck you split in Studio when playback moves outside a prepared section. A solo Bass deck goes quiet until Studio resumes. Prepare the full track before using a bass solo live. Old three-part files remain available for replay. Selecta prepares new four-part files for live use.

The app starts near the playhead, in six-second sections. The strip below the deck overview and the times under **Separation** show which sections are ready on this computer. **Studio here** means the prepared split is in use. Elsewhere the deck uses **Instant**. Switching to Instant changes what you hear. **Pause** stops computation and **Resume** continues. Prepared sections stay in this copy’s Data folder for the exact edit, about 3.4 MiB each. **Settings → Library & storage → Advanced → Studio stems cache** caps their total (4 GB unless you change it): when a new section would pass the cap, the sections used longest ago are removed first, never those of a track on a deck. **Clear cache** removes the rest. A removed section is prepared again when needed. A replay that used one plays its recorded master WAV, or asks you to prepare that track again.

The stacked waveform keeps a faint outline of the full track when you remove a part. Use the deck overview to see the original throughout. Listen before relying on a soloed part. Both methods estimate sounds from a finished mix.

Prepare tracks before a busy set. Studio accepts tracks up to 20 minutes and waits for memory when needed. While Selecta warns that the sound is cutting out or close to it, preparing pauses. It goes on when the warning ends.

In a room, each desktop prepares its own stems from buffered audio, even on another DJ’s deck. **Waiting for audio** means the section hasn’t finished loading. The room clock switches a section to **Studio** only when everyone connected has prepared it with the same version of the stem engine and has Studio selected. Until then the deck’s part buttons have an amber border, and **Separation** names who it is waiting for.

If someone joins mid-set, the room uses **Instant** until the newcomer catches up. A DJ in a browser or a DJ choosing **Instant** keeps the room on Instant. Listeners don’t, except on a deck they play or a track they supplied. They hear Instant where the DJs have Studio, and they always hear the bass and the instruments together there.

## What does the fifth knob do?

Each channel has a **Color** knob under Low. Select the effect beside the crossfader. All four channels share the selection. A centered knob passes the original signal through. Double-click the knob to center it or choose Off to bypass every strip. When a friend is using Color on a playing channel, center that channel before changing the shared selection.

| Selection | Turn left | Turn right |
| --- | --- | --- |
| Filter | Keep lows | Keep highs |
| Space | Dark reflections | Bright reflections |
| Dub Echo | Dark, dotted repeats | Brighter, shorter repeats |
| Crush | Fewer bits | Lower sample rate |
| Pitch | Shift down, up to an octave | Shift up, up to an octave |
| Noise | Dark noise sweep | Bright noise sweep |

The FLX10 uses a built-in mapping. In MIDI Learn, select the button and knob targets for your controller. Pressing the active effect’s learned button bypasses the effect. The channel fader closes the effect along with the music. You can preview the result on headphone cue and the master stays clean.

The names come from the manufacturer’s [DDJ-FLX10 hardware control table](https://downloads.support.alphatheta.com/software_info/dj-controllers/DDJ-FLX10/DDJ-FLX10_HardwareDiagram_rekordbox_E1.pdf#page=2). Selecta implements its own sound for each effect.

## When a file changes on disk

If Selecta read the file before it changed, it can recognize the same audio after you edit tags, change the artwork or move the file. That keeps your cues, grid, playlist positions, play count, private mark and Beatport choice together.

If the file is missing, pause the deck and use **Choose file…** to load a replacement. When Selecta hasn't matched the audio, choosing a file doesn't transfer cues.

| What you do | WAV, FLAC, AIFF | MP3 | M4A and other formats |
| --- | --- | --- | --- |
| Rename or move | Kept | Kept | Kept |
| Edit tags or artwork | Kept | Kept | A new track for now |
| Convert between WAV, FLAC and AIFF at the same bit depth and sample rate | Kept | | |
| Encode again, trim, change the volume or use another master | A new track | A new track | A new track |

- Selecta sees a change when you import the file again, or by itself in a folder under **Library → Music folders**. In a linked library, refresh it and open the track again. Serato writes each cue into the music file, so every cue saved there is such a change. Your own cues stay.
- If the old and new files are both here, each keeps its own cues. A new copy of a private track is private too, unless you unlock it. An unlocked copy stays unlocked when its tags change. When you delete the old file, its work moves to the copy. If the old file of a private track comes back, it is private too.
- A shared track stays shared when a music folder finds its file with a new title, also while the old version is on a deck.
- Cues you already set on the new file stay, and the old ones stay with the old version. A grid or main cue you set on the new file stays too, and the old hot cues still move over.
- A drive that isn't connected is not a deleted file, even if another drive has its letter. Nothing moves until the same drive is back without the file.
- A track on a deck keeps its version until you load another.
- Two mixes with the same name are never joined. Only identical sound counts.
- Tag edits made inside Selecta, sampler pads and prepared stems still belong to the exact old file.

Selecta must read a file once before it changes. It does this in the background, only while you practice alone with nothing playing or recording. Tracks with cues, playlists or a private mark go first. A file changed before that first read can't be matched.

An import also reads a few files right away, even while decks play: those with exactly the length of a private track, or that replace a file with your work. It does this at low priority. Opening a changed file from a linked library reads it before it loads. A copy that Selecta can't compare yet, such as one opened from a linked library during a room, or one it has not read since you updated, is locked at the next quiet moment. Until then it is not private.

The old version stays in the library file, out of sight. If you put the old file back and import it, it takes its place again with your latest cues, or with its own if they never moved. Before the first change of this kind Selecta saves a copy of your library as `collection.before-kept-cues.json` in the Data folder. To go back to it, close Selecta and rename that copy to `collection.json`. You lose later changes.

Notes for developers: `Sounds.json` in the Data folder maps each exact file ID to its sound, the disk it was read from, and whether it still needs comparing with private tracks. You can delete it, but files changed before the next read are then new tracks, and copies not compared yet stay as they are. `engine/src/audio_id.rs` makes the value: the website's hash of the audio without tags, plus sample rate, channels, bit depth and an MP3's start and length. `src-tauri/src/desk/catalog/sounds.rs` decides what moves. The value never leaves this computer and is never logged.

`src-tauri/src/desk/catalog/alike.rs` also finds copies that are not identical, such as an MP3 of a WAV, and other versions of a song. It works while nothing plays, one track at a time, and never moves anything. `Alike.jsonl` holds what it found and `Prints.bin` a fingerprint of 32 bytes for each second of music. Delete both to start again. The library request `alike` with a track's `id` answers with a level for each related track:

| Level | Meaning | May be linked without asking |
| --- | --- | --- |
| A | Every sample is the same | Yes |
| B | The same recording from start to end in another encoding, loudness, clock or with other silence at the ends | Yes |
| C | Another version, or a copy with something missing. `differs` says what and where | No, only suggested |

`stretches` says where each moment is in the other file. A cue outside them must not move. `engine/src/same.rs` decides, and [Same recording](../Tests/same-recording/README.md) measures how often it is right.

## Where is my music in the library?

| Where | What it shows |
| --- | --- |
| **All tracks** | Everything, with each recording once |
| **Rekordbox**, **Serato**, **VirtualDJ**, other linked libraries and **Beatport** | Click its picture in the row above the playlists. **All Rekordbox** and so on shows every track of that library, with its folders and playlists below. In a new profile the folders start closed. |
| **Folders** | Only the folders you added under **Library → Music folders**. The name shows the folder and everything inside it, the arrow its subfolders. |
| **My tracks** | Every local file: your music folders, files you dropped, folders you imported once and files of linked libraries |

A folder that only a linked library uses is not listed. Its tracks are in **All tracks**, in **My tracks** and under that library. Each pane remembers what you open and close. The playlist search looks in every source, and Ctrl+K scrolls to the right one. On a controller, press the browse knob on the name of a source or a folder to open or close it.

A Mac leaves a small `._name` file next to each file it copies to a shared drive. These hold no audio, so Selecta leaves them out, also when a linked library lists them. The other tracks of a playlist keep their order.

## How does a library refresh work?

Choose [Library → Music folders](Connections.md#find-music-on-this-computer) to follow folders and select the best local copy for Beatport entries. You can keep browsing while it checks your collection.

Use local folders on their own or follow a [Rekordbox collection](Rekordbox.md). The installed copy looks for the database first. If you choose XML, update the export when you want your changes to reach Selecta.

| What happens | What you see in Selecta |
| --- | --- |
| You add a cue here and another in Rekordbox | After the next refresh, both appear on the same edit. |
| Both use the same pad | Your local pad wins. The imported cue remains available in the cue list. Removing the local pad reveals it. |
| You hide an imported hot cue | That pad stays hidden for this edit until you restore it. The source is unchanged. |
| A memory cue moves upstream | Its new position is a new mark. A rename at the same position preserves its hidden state. |
| You change only the starting cue | That starting point stays local. The artist, key and unedited fields follow the next refresh. Tempo and the first beat stay together as a grid. |
| You hide an imported cue used as a start | The cue leaves the pad. The starting position is a separate setting in **Edit track → Grid**. |
| A source playlist changes | Your additions follow the original row you chose, or go to the end if it disappears. An independent copy keeps its own order. |
| You replace a file with a different edit | The new audio gets its own identity. Old cues and recordings keep referring to the original bytes. |
| A refresh fails | The last successful collection remains available. Missing or unsupported tracks are identified. |

**Plays** combines the count in the latest collection with plays made locally since using Selecta. A local play counts on its first audible contribution to the master. Previewing privately, closing and reopening the channel or reviewing a recording adds no extra plays. The two systems count independently. A performance counted separately by both can appear twice in that total.

The published [collection export](https://cdn.rekordbox.com/files/20260409151936/rekordbox7.214_manual_EN.pdf#page=246) and [XML fields](https://cdn.rekordbox.com/files/20200410160904/xml_format_list.pdf) describe XML. [Rekordbox setup](Rekordbox.md) covers automatic discovery and database limitations. The [key table](https://mixedinkey.com/camelot-wheel-/) defines the key conversion. The importer preserves tempo markers, using a straight grid for this version. The reader writes only to this app’s data folder and temporary working files.

## Listening to SoundCloud links

Paste a public set link in **Playlists → Import playlist** and choose **Browse in SoundCloud player**. Double-click an individual SoundCloud track to open its player. Press Play when you’re ready to listen. The player uses system audio, so desktop capture or a live speaker output may pick it up. Close the dialog before returning to the mix.

To load a deck, choose a matching recording from your library or pick a local file. Check the version and artist before linking. This replaces just the selected row in the selected editable playlist. Sharing settings stay unchanged.

## SoundCloud sign-in for local development

In **Playlists → Import playlist**, choose **Connect with SoundCloud**. Use **My playlists** for your own sets or paste a public `https://soundcloud.com/artist/sets/name` link and choose **Review**. Selecta shows the running order and flags previews and blocked tracks. Choose **Import privately** to save the references. A missing page or track count mismatch stops the import so the list cannot silently lose tracks. Importing an identical private list opens the existing one.

Selecta Desktop can read playlist metadata and [link or upload your recordings](Connections.md#link-or-upload-a-recording-on-soundcloud) using your own [SoundCloud application registration](https://developers.soundcloud.com/docs/api/guide). SoundCloud [requires Artist Pro to register a new application](https://developers.soundcloud.com/docs/api/register-app).

Register the exact callback `http://127.0.0.1:41769/soundcloud`. Supply `SELECTA_SOUNDCLOUD_CLIENT_ID` and `SELECTA_SOUNDCLOUD_CLIENT_SECRET` to the local process through your secret manager. Keep both out of the source tree and installer.

Choose **Connect with SoundCloud** to approve access in the system browser. Selecta checks the callback state and uses PKCE. The callback times out after three minutes. Only one Beatport or SoundCloud browser sign-in can use this port at a time. The native app keeps the access token in memory. Connect again after expiry or restart.

For testing with an existing user grant, `SELECTA_SOUNDCLOUD_ACCESS_TOKEN` takes precedence over browser sign-in. Remove it from the launch environment and restart to switch accounts. An expired override must be replaced or removed. Never paste any credentials into a playlist URL.

Choose **SoundCloud → Disconnect…** on a saved recording to remove this profile’s set links and revoke the desktop sign-in. A test grant issued elsewhere is disabled for this run only. Remove it from the launch environment to stay disconnected.

These settings are for an individual developer's machine. A distributed sign-in needs a server to hold the app secret. A playlist entry identifies a track. Importing it gives Selecta no audio file or rights to stream it into a deck.
