# Music and events

You can play, record sets and run a private room without a service account. Beatport, Selecta and VRDex are optional. Connecting a service never starts a broadcast.

## Find music on this computer

Open **Library → Music folders → Choose folders**. Select one or more local folders, including the one where you save purchases. You can close the window. The app includes subfolders and checks again on startup and about every 30 seconds while idle. It checks the selected track and the surrounding playlist first when it can identify them. Playback, recording and rooms take priority. Newly discovered tracks start private.

Use **Check now** after plugging in a drive. **Stop checking** keeps the music and cue points in your library. An overlapping folder still covers its own subfolders. For a one-time import, choose **Library → Import folder once** instead.

**Prefer lossless copies** starts on. It applies to Beatport entries, including those in a linked Rekordbox playlist. Existing local playlist rows keep the file you chose. A choice made in **Beatport source** takes priority. Turn the setting off to keep the reference copy when an alternative lines up. The change applies to future loads.

- A Beatport number or ISRC helps identify the recording. Without one, the app looks for a unique match on artist, title, mix and duration and checks other available details. This is an estimate when the playlist contains no audio.
- For multiple copies, the app compares both channels throughout the recording, allowing a small fixed delay. It can spot a missing section or a different edit even when the name and length match. A conflict between equally plausible edits goes to **Review**.
- Among aligned copies the app prefers stereo, then a lossless codec, then bit depth or bitrate and sample rate. A file converted from MP3 to FLAC cannot recover the lost detail. The app cannot tell how a master was made. Check very short clips and recordings longer than 20 minutes by ear.

A file named after the track with no artist can join a comparison. It needs another identified copy with matching audio before the app can use it. If the music starts earlier or later in the chosen file, **Beatport source** shows the difference. Imported cues, loops and the first beat follow that difference. The app treats the first identified local copy as the reference for those marks. Check the downbeat by ear if the original online edit might differ. Marks you set on a specific file stay where you put them.

If one drive disappears, the app checks the bytes of an identical copy in another music folder before using it. Choosing folders never signs in, streams or downloads music.

## Use a Beatport track

Load a missing Beatport row like any other track. If you are signed in and your plan allows it, the deck shows the download and then holds the track, stopped. If not, **Library → Beatport** opens at that track with the reason. In **Library**, paste a Beatport track link or type the track number and press Enter. This searches your computer. The track number on the details panel opens its page in your browser.

**Playlists** shows saved Beatport lists and the Beatport entries in your own and linked Rekordbox playlists. Search by playlist or folder. **Need files** shows lists with missing or unresolved entries. The count includes repeats. Open the main library to see the other tracks in a mixed playlist. You can also paste the link for a saved playlist, chart or release into **Library**.

Double-click a ready track or choose **Load on Deck**. The first empty deck loads it and waits for **Play**. With all decks occupied, the current tracks stay put. In a room, confirm sharing before loading a private track.

| In the library | What to do |
| --- | --- |
| **Matched** or **Local** | Load the track. Use **Beatport source** in its row menu to inspect or replace the file. |
| **No file** | Choose **Music folders** or select a single file. **My purchases** opens the [Beatport downloads page](https://www.beatport.com/library/downloads). |
| **Review** | Check the artist, title, duration and filename. Select the recording you want and confirm the choice. |
| **Offline** | Reconnect the drive or choose another copy. The previous file’s cues and recordings stay with that edit. |
| **Unlinked** | The app waits for you to choose a file or select **Try automatic matching**. Unlinking never deletes music. |

**Music folders → Check purchases once** checks a folder of numbered or tagged purchases without adding it to the list of folders to watch. You can also listen to possible copies and choose a file yourself.

For a linked playlist with only a primary artist, the app can also recognize that name in a longer list of collaborators. The release, track number, edit and duration must agree. Similar names or a shared record label alone cannot decide which file to play.

```mermaid
flowchart TD
    A[Choose music folders once] --> H[Check local files while idle]
    H --> B{Is the playlist entry ready?}
    L[Open a playlist or paste a link] --> B
    B -->|Yes| C[Load on an empty deck]
    C --> P[Press Play]
    B -->|Unsure| D[Compare copies]
    B -->|Missing| E[Choose a file or save a purchase in a watched folder]
    E --> F{Which copies agree?}
    F -->|One recording or aligned copies| C
    F -->|Conflicting details| D
    D -->|Link this copy| C
    D -->|Leave unresolved| L
```

Changes affect future loads. A playing deck stays on its original audio. New files added through the Beatport window start private. Existing files keep their privacy settings. See [sharing in a room](Rooms.md) before placing a private track on a shared deck.

### Beatport playlists from Rekordbox

When Rekordbox is on this computer, your Beatport streaming playlists appear under **Beatport → From Rekordbox** in the playlist list, without signing in. Selecta reads the copy Rekordbox keeps for its Beatport browser (`%APPDATA%\Pioneer\rekordbox6\.cache\.beatport`, or the `rekordbox7` folder). It reads it again whenever it reads your Rekordbox library, and **Refresh** in the Rekordbox source does the same. Nothing is written there, and nothing is sent anywhere.

**Sync from Beatport** appears on incomplete and uncached playlists in builds with Beatport sign-in. Sign in once using the account that owns the playlists. Selecta reads your account playlists in the background and replaces matching cache entries. You can watch progress under **Beatport → Playlists**. Sync reads track lists only. Audio downloads are separate.

If sign-in is unavailable or the playlist belongs to a different account, you can still open it in Rekordbox’s Beatport browser to refresh the local cache.

Tracks without a local file show as missing rows, as in any Beatport list.

### Pick up browser downloads

If you only want to check a browser folder for numbered purchases while the Beatport window is open, choose **Settings → Browser purchases → Watch a folder** there. This checks finished files in the folder itself. Partial downloads and unrecognized files stay in place. Use **Music folders** for ongoing checks and subfolders.

Checks pause while mixing, recording, previewing, using a room or listening to an external input. Choose **Stop watching** to forget the folder. This leaves your music, existing links and the destination for in-app downloads alone.

### Find a renamed recording

Choose **Possible copies** to check recordings already in the collection. A catalog number can identify a candidate. Without one, look for a recording code, or the same title and version with at least one artist in common, with a duration within two seconds. A file with the Beatport number in its name and the same title, artists and length counts as **On disk** without a check. Two edits can share those details. Compare the file and both catalog numbers before confirming. A suggestion never replaces a track or starts playback. If none fits, choose another file.

Select a file and drag the preview slider to a section you recognize. Press **Preview in headphones** to hear up to 12 seconds. With one stereo output, **Preview on speakers** works in offline practice while the decks and sampler are silent and external inputs are disconnected. Starting playback stops a speaker preview. **Back** stops the preview and leaves the track unlinked. After **Link local file** or **Use this edit**, load the track when you’re ready.

### Online options

Drag a missing Beatport entry onto a deck, double-click it or press Load on your controller. The track downloads in your chosen quality, ahead of other downloads, and loads on that deck. If the deck changed in the meantime, it keeps what it has and the file stays in your library. When the Beatport window opens instead, sign in or choose a local copy, then press **Load on Deck** to finish. The original deck stays selected only for that recording.

Choose **Library → Beatport → Sign in → Sign in to Beatport**. Beatport’s own sign-in page opens in a small window. Type or paste your details there and follow anything else the page asks for. The window closes by itself when you’re done. Selecta doesn’t read or save your password.

- The title bar shows the address of the page. While you sign in it starts with `https://api.beatport.com` or `https://account.beatport.com`.
- Other links on the page open in your browser. If you reset your password there, come back to the window and sign in.
- Browser extensions don’t work in this window. A password manager with its own app can still fill in or paste.
- To stop, close the window or choose **Cancel sign-in**. It also stops after ten minutes.

| Message | What to do |
| --- | --- |
| **Can’t reach Beatport** | Check your connection. Local files still work. |
| **Beatport asked for something Selecta can’t open** | Sign in at beatport.com in your browser, finish what it asks, then try again. |
| **Beatport didn’t send Selecta a sign-in** or **declined the connection** | Try once more. If it repeats, **Help → Diagnostics** lists the pages the window went through, without your details. |
| **Beatport isn’t accepting sign-ins from Selecta** | Nothing is wrong with your account. Use [browser purchases](#use-a-beatport-track) until Selecta is updated. |
| **Beatport doesn’t let this account connect** | Use [browser purchases](#use-a-beatport-track) and files on this computer. |

If you set up your own Beatport application ID, sign-in uses your normal browser instead.

**Stay signed in** lets Windows protect a saved refresh token. Leave this off for a single session. The sign-in window’s cookies are deleted either way. **Disconnect** stops transfers and clears the saved connection. Local matching and [browser purchases](https://support.beatport.com/hc/en-us/articles/4412668129428-How-do-I-download-multiple-tracks-at-once) also work without signing in here.

Account features were checked with an offline service. Live sign-in, provider responses and download access remain unverified. This build does not stream subscription tracks.

#### Your playlists

Once you sign in, every playlist in your Beatport account appears under **Beatport** in the playlist list with all its tracks, in order and with repeats. The names appear at once. Opening a playlist reads its tracks first, and Selecta reads the others in the background, one after another. It does this after sign-in, at each start while you stay signed in, every 30 minutes, and when you choose **Refresh** under **Playlists** or **Settings**. While it runs you see "Reading playlists 37 of 152" there and at the bottom of **Library**, or why it stopped. The rows you are looking at stay where they are. New ones join when you turn a page, search, filter, open the tab again, or when everything is read. Mixing and playback carry on as usual. A playlist that can’t be read is listed with the reason, and the others continue.

- **What is read:** the list of your playlists (name, track count, last change) and each playlist’s tracks (Beatport number, title, mix, artists, label, key, BPM, length, ISRC).
- **What is stored:** that playlist information, in your profile’s library file. Sign-in is kept as described above. Syncing never downloads or streams audio and never changes anything on Beatport.
- **Pacing:** one request at a time with a pause of almost a second between requests, shorter for the names and the playlist you opened. If Beatport asks Selecta to slow down, it waits as long as Beatport says, or longer each time, and continues later. Only playlists whose last change or track count differ are read again. Finished playlists are saved every few seconds, so an interrupted sync continues where it stopped. Without a connection it stops and tries again after 15 minutes. **Disconnect** stops it straight away.
- **Unusual playlists:** an entry Beatport no longer offers is left out and counted on the list. A playlist over 5,000 tracks keeps its first 5,000. A playlist you delete on Beatport goes away here after the next complete sync.

One entry per playlist: an account playlist replaces Rekordbox’s cached copy when the playlist number and the name or track count agree, or when exactly one account playlist has the same name and track count. Otherwise both stay, and the cached copy stays under **From Rekordbox**. A cached list has **Sync playlist** to read it from your account.

**Check connection** in **Settings** renews the sign-in, then reads the first page of your playlists and the first page of one playlist. It writes what came back to the log and to **Help → Diagnostics**: status codes, field names and value types, paging fields and which expected fields were missing. It records no token, password, cookie, e-mail address, playlist name or track title.

1. Use **Catalog** to search or paste a track, playlist, release or chart link. A public playlist link (`beatport.com/playlist/…`) opens from the catalog; if Beatport doesn’t share that playlist with apps, the panel says so. **Playlists → Online playlists** shows the connected account’s lists.
2. **Save playlist** keeps a release, chart or public playlist on this computer, in order and with repeats. **Sync playlist** reads one list again now. Neither action downloads audio or writes to the provider.
3. Select a track for download or confirm the number of missing files in a batch. A batch skips repeats, linked tracks and review cases. **Downloads** shows progress, problems and retry options.
4. The player checks the format, embedded credits and decoded length before saving any file. Completed copies survive a stop or disconnect. An unavailable download still has the local file options above.

**Pause** keeps the unfinished tracks in order while the app is open. **Resume** restarts an interrupted file from the beginning in the chosen format. It checks for local copies again first. If Beatport refuses a download, you can find a local file and resume the tracks still waiting. **Retry** skips problems already resolved with local copies. Closing the app, disconnecting or clearing the queue discards waiting requests. Completed files stay on disk.

An application ID alone does not guarantee access to full tracks. [Beatport’s integration guide](https://partnerportal.beatport.com/hc/en-us/articles/17275088682772-Beatport-Integrations-Program) describes catalog, playlist and playback access.

## Bring a playlist into practice

1. Open **Library → Selecta online playlists**. Choose **Sign in to Selecta**. Enter the code in your browser and approve the permissions you want. If one is missing later, choose **Allow in browser** here. **Sign out** ends access on this computer.
2. Choose **My playlists**, **Shared with me** or **Groups**. Open a playlist. Browsing reads the order and file references. It does not download music.
3. Check missing edits and repeats. For a Group, **Download** saves the available missing files to **Data/Selecta**. The button shows the file count and total size first. New files start private and remain on this computer after disconnecting. Stopping a batch leaves completed copies in place.
4. Save exact matches as a local playlist. Repeats keep their places. Rename your copy, edit it offline or replace it after reviewing changes.

```mermaid
flowchart TD
    A[Choose a playlist] --> B[Check local matches]
    B --> C{Want a missing edit?}
    C -->|Group file available| D[Keep files privately]
    C -->|Bring my own copy| E[Add a folder]
    D --> F[Check access and file identity again]
    E --> B
    F -->|Changed| B
    F -->|Verified| G[Save matched rows in order]
    C -->|Skip missing rows| G
```

A member key needs `playlists:read`. Add `library:read` for personal file matching and `vault:read` for available Group files. The app checks the specific Group entry and the full file hash before and after a transfer. The per-file limit is 4 GiB. A withdrawn entry cannot authorize a new download. Revocation leaves previously saved files alone.

For a Beatport row, **Find file** lets you choose the local recording and then return to the preview. If there is already an automatic match, select **Use this copy** to confirm it. Saving checks that the file is still linked. Other unresolved references and approximate matches stay in the preview. Group access and room membership are independent. Importing sends no changes to Selecta and a room invite never puts your music into a permanent pool.

## Vault on Windows

Sign in from **Library → Selecta account**. Check your code, then choose **Copy + open Browser**. After approval, accept the browser’s prompt to return to Selecta or switch back yourself.

Open **Vault** in the desktop library for tracks you already keep there. Filter to **Vault only** to see missing files. Download a selection or check the count and size before downloading the current view. A cloud track you drag onto a deck loads paused once the app has verified its copy. Beatport purchases show their credits when available and the store’s track number otherwise.

Use **Keep in my vault** on a track or a selection to review the files first. **Sync to Vault** also lets you choose multiple playlists or the whole library. After confirmation, it includes new eligible tracks and playlist changes. Tracks over 20 minutes stay out until you tick them there or keep one yourself. Use **Pause** to stop automatic work. Local file removals leave Vault copies intact. A recording alone lets transfers continue. Transfers slow down during playback and in a room so audio takes priority.

Private tracks are skipped unless you select one on its own and explicitly allow it. Uploads use private storage and send the filename and audio details. Your annotations, tags and marker edits stay on this computer. A copy you download starts private.

## Playing vault tracks in a browser

On a desk with **Open Vault**, choose it in the library or open **Library → Selecta Vault**. If you want to upload music, check **Also let me upload music**. Choose **Sign in to Selecta**, then **Continue to Selecta**. Enter the code shown on the desk. The approval page may describe this as a desktop sign-in. Check that the request says **Selecta in this browser**. Allow **Download audio** to play music and **Upload audio** if you requested it.

Open one of your folders. **Add** puts a track in this tab’s library. **Load A** and **Load B** load it onto the named deck if it is empty. New Vault tracks start private. To play one in a room, choose it in your library and confirm sharing.

To keep a new track, use **Upload a track to Selecta private** and choose one WAV, MP3 or FLAC file up to 128 MB. The browser sends that file only. The upload stays in your vault after sign-out. Tracks opened only from Vault, and their edits, last for this visit. Signing out with those tracks open closes the decks and leaves your room. Finish your mix first.

## Find the lineup or show a room picture

Open **Session → VRDex events and profile**. In **Event lineup**, paste a public event link. The app shows the published running order. When an organizer marks a supported player link for copying, you can copy that exact address. It checks the event again first. The schedule cannot tell you who is actually on air.

**Room profile** holds the VRDex profile your rooms see. With a Selecta account, choose **Connect VRDex** and connect it in your browser. Selecta then uses your profile by itself. If you have several, pick one. A profile that is not public on VRDex is never used in a room. **Reconnect VRDex** appears when VRDex no longer accepts the connection.

Until VRDex is connected, or without a Selecta account, you can paste your public profile link, check the name and choose **Use in rooms**. You can remove the link or turn off sharing when you join. Changes apply to the next room. A pasted link is self-selected and gives no authority over a room.

Another DJ's connected account proves their profile. Selecta asks for it when you open **People** or run the Stage, and prefers it to a link they pasted. It works while that DJ allows friend requests in the room. A pasted link looks the same.

**Show profile pictures** is on. This computer then asks VRDex for the public pictures and logos of the DJs in your room. Initials and names work offline.

```mermaid
flowchart TD
    A[Session → VRDex] --> B[Look up an event]
    B --> C[Read the lineup or copy an existing player link]
    A --> D[Connect VRDex or paste a public profile]
    D --> E{Share when joining?}
    E -->|Yes| F[Show the link in this room]
    E -->|No| G[Join with the room name only]
```

These lookups use the [VRDex public API](https://vrdex.net/api/v0/openapi.json). Public event details, individual performer sources and the final program are separate. A world display code picks public schedule information. It gives the app no right to control the world. The app cannot create a program URL, charge for a relay or start a stream. Existing one-link players and OBS can still be used separately.

### Find a shared set

**My sets** looks up your public VRDex handle. Check it, then choose **Find sets**. Nothing is sent when you open the tab. **View sets** lists the timed slots that credit the selected profile. A shared slot appears once. An **On air** indication needs a fresh observation from the event. It expires within 15 seconds. Choose **Refresh** to check again.

**Review on VRDex** checks the event, slot and profile IDs again before opening that row in your browser. If the lineup changed, pick the set again. A link to a public profile is a lookup aid. The site handles sign-in and publishing separately.

## Save a tracklist for VRDex

Open **Recordings**, review a recording with replay data and choose **Tracklist**. Start with blank labels. Enter the names you want other people to see and switch off individual passages you want to omit. A locked edit stays out even if another playlist contains it. Only the person preparing the file can decide whether the words they typed are appropriate to share.

```mermaid
flowchart LR
    A[Recordings] --> B[Review]
    B --> C[Tracklist]
    C --> D[Enter labels and choose passages]
    D --> E{Trimmed audio?}
    E -->|Yes| F[Set original start and end]
    F --> G[Review tracklist]
    E -->|No| G
    G -->|Edit| D
    G --> H[Save JSON locally]
    G --> I[Copy JSON]
    H --> B
    I --> B
```

If the shared audio begins later, choose **I trimmed the recording**. Enter the start and end in the original recording as minutes and seconds or as frame counts such as **48000f**. The new start becomes zero. Trimming clips any overlapping passages. The timeline keeps gaps, including silence before the first named entry. This only describes a continuous section at its original speed. Reordering or editing the middle of the recording needs a different timeline.

**Review tracklist** shows the labels, times and exact file contents. **Save JSON** creates a new file in **Data/Exports**. The file contains version 1, a 48 kHz sample rate, frame count and up to 512 entries with a label, inclusive start and exclusive end. It has no local track IDs, room information, control history or audio. The desktop does not publish the file. The detailed CSV and room exports are for local use.

In the development build, **Copy JSON** puts the same reviewed text on the clipboard. You can copy without creating a file. If Windows blocks the clipboard, use **Save JSON**. Reopening the recording starts with blank labels again.

## What was tested?

The packaged desktop uses offline examples of [Selecta playlists](https://github.com/BITRATE-Labs/selecta/blob/b20be14eaa1ab6fd9e7c9b97f169c44a3733ceb8/packages/schema/convex/lib/playlists.ts#L142-L169), [Group file access](https://github.com/BITRATE-Labs/selecta/pull/153) and VRDex public responses in its test profiles. The Group tests cover exact files, repeated rows, corruption and withdrawal during a download. Live account access, identity verification, world connections and paid services remain unverified.

## Link or upload a recording on SoundCloud

On Windows, [configure SoundCloud sign-in](Library-and-pads.md#soundcloud-sign-in-for-local-development) and choose **SoundCloud** on a finished recording or in Review. Choose **Connect with SoundCloud** if needed. Check the account shown above your uploads.

```mermaid
flowchart TD
    A[Recordings or Review] --> B[SoundCloud]
    B -->|Sign in if needed| C[Approve in browser]
    B -->|Connected| D[Your uploads]
    C --> D
    D -->|Existing track| E[Confirm link]
    D -->|New track| F[Check title, range and permission]
    F -->|Upload privately| G[SoundCloud accepts the audio]
    E --> H[Linked recording]
    G --> H
```

To link an existing upload, search by title or page through your uploads, choose **Link…** and confirm **Link upload**. **Open on SoundCloud** opens the track in your browser. For a private upload, sign in to the same account there. Use **Unlink…** to remove the local link. Linking and unlinking leave SoundCloud unchanged.

To send audio, choose **Upload this set…** on an unlinked recording. Check the title and range. If necessary, adjust the range in Review first. A saved WAV can upload from Recordings. A replay without a WAV needs Review and the original tracks to recreate the mix. The resulting WAV must fit within 4 GB.

Confirm you have permission to share all of the audio, then choose **Upload privately**. SoundCloud processes the mix after accepting it. You can publish it later on SoundCloud. If the connection drops, check **Refresh uploads** before trying again. Link any copy already accepted.

## Recording backup is a future option

Keep each DJ’s recording and replay local by default. If enabled later, the app could give each recording its own ID, upload the audio once to private storage and retry with that ID. Selecta could analyze the music. A separate publishing choice could let VRDex use the same recording and an audible-only track timeline on the event page. This build has no automatic cloud backup. The optional SoundCloud upload above sends only the set you choose.
