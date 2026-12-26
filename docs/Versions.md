# Playing together across versions

Open **Help → Version and updates**. The app number tells you which fixes you have. The room number tells you whether you can play together. The 0.6.0 installer and 0.6.1 previews require a one-time manual upgrade. Every Windows build checks the public [GitHub releases](https://github.com/BITRATE-Labs/selecta-desktop/releases) and accepts only a release signed with the key built into it.

## What's new in 0.8.0

- Stay in the room when a PC or connection stalls. Selecta catches up with the music. Friends on 0.7.12 can still join.
- Talk to the other DJs with **Voice chat** in the title bar. Hold F8 to talk. The audience, recordings and stream never hear it. Some networks block direct calls.
- Read hits, drops and quiet parts at a glance in new **3 Band**, **RGB** and **Deck colour** waveforms.
- Speak to the crowd with the audience mic in Solo. **Talkover** lowers the music, and the decks keep playing.
- Play your own copy of a room track instead of downloading it. After a late join you soon hear exactly the mix the others hear.
- Map or check your controller while music plays, and switch to ASIO in one step. Faders pick up without a jump when you finish.
- Open your Serato or VirtualDJ library with its crates or lists, cues and grids. Check a few tracks before your first set.
- Choose whose playlists you see from one row: yours, each friend’s, Rekordbox, Beatport and the rest. Shared playlists keep their order and folders. Press **Ctrl+K** to find anything. Sign in to Beatport on Beatport’s own page.
- Load tracks from your other PC with **Settings → Library → My computers**. Private tracks stay out.
- Keep cues, playlists and private locks when you retag, rename or move a WAV, FLAC, AIFF or MP3. Some tracks may be private again after this update. Selecta names them once.
- Keep Selecta in the tray, and recover your library after a power cut.
- Automatic recordings start with the first sound, skip empty air, end with the music and go on after a room dropout. Older versions can’t open the replay of a new recording, but its WAV plays anywhere.
- See how close the sound is to cutting out on the **Sound load** meter in the bottom bar, with one thing to do when your PC falls behind. The window stays smoother on slow and 4K laptops.
- Put **Live shaders** on your stream. They follow your mix and turn from scene to scene without cuts. **Limit flashing** starts on.
- See on the **Visuals** button whether your visuals are on screen. Selecta warns you when the OBS stream drops.

## What's new in 0.7.12

- Take a playlist to another Windows PC with optional audio and analysis. Import the package privately from the playlist sidebar.
- Open one editor for the beatgrid, cues, loops and phrase markers. Press Space to preview from the cursor, pause and resume.
- Keep the opening bar when the grid starts a few milliseconds early. Short fills in a sustained drop are less likely to split it.
- Confirm live eject on the deck. Stem buttons stay in place and selected playlists highlight during a drag.

## What's new in 0.7.11

- Edit phrase markers alongside the beatgrid, halve or double the tempo, and apply a suggested grid straight from the deck.
- Import playlists from XML and M3U8. Link local audio to provider entries and edit track details from the deck or library.
- Switch between Practice and Performance, track elapsed set time and trim recordings for review.
- Adjust the waveform playhead and control bass separately in Studio. The FLX10 Instruments button still controls bass and instruments together.
- Select saved visual scenes through local agent control when enabled.

## What's new in 0.7.10

- Compare imported beatgrids with Selecta on load. Choose **Later** to leave a reminder under **Filters → Needs grid review**.
- Share cue positions and see cursors in the library. Room owners can grant individual deck access. Owners and DJ leaders can close the room for everyone.
- Find tracks with **Ctrl+K**. Sign in to Beatport or locate missing audio when loading a track.
- Choose whether to share usage and playback issues under **Help → Usage analytics**. Sharing starts off.

## What's new in 0.7.9

- Play on up to eight decks. Room 2.13 requires everyone to update, including browser listeners.
- Find opening tracks, filter by performance history and label sets as you record.
- Enable Drop Preview in Labs to audition a pair through a separate headphone output.
- Export a trimmed master and reviewed credits for SoundCloud.

- Stage, SteamVR and ASIO are available. Windows audio remains the startup default.
- Monitor audio from another Windows playback device in headphones with a separate volume control.

## What's new in 0.7.7

- Share selected playlists with DJs in a room. Choose who can browse, preview, load or download tracks in Library > Sharing.
- Set up a controller on first launch. Choose how knobs and faders take over when their positions differ from the mix.
- Live Load starts incoming tracks in sync with a playing master. Turn it off to cue tracks manually.
- Played tracks stay gray while loaded and turn red when unloaded from every deck.

## What's new in 0.7.6

- Hold Shift and use the FLX10 jump arrows to move 16 beats. The arrows alone still move four beats.
- Right-click tracks to add them to the play queue. In solo mode, Auto Mix can load the next track and fade it in over the last eight seconds.
- Smart Snap and Recommended can match delayed bass entries. Name cues **Drop** and **Bass** to mark the delay yourself.
- Stage layers can follow the bass, mids, highs or full mix. Spiral zoom follows the bass.

## What's new in 0.7.5

- Select playlist rows with Shift-click, Ctrl-click or Ctrl+A. Copy and paste tracks between playlists. Delete removes selected rows from your own playlist.
- Room names appear in the title bar. Reactions now fan out in larger bursts.
- The selected layer stays visible in the packed preview. The Selecta logo pulses with the music.

## What's new in 0.7.4

- Mark mix links the preceding cues on playing decks. Recommended uses past combinations, key, tempo and artist.
- Right-click a deck title to search and pin playlists. Right-click an auto cue in the track overview to save a memory cue without seeking.
- Smart Snap favors nearby saved cues. Click a deck number to clone a track to another available deck.
- The Master spectrum shows lift and reduction. New profiles start with gentle upward compression. Saved settings stay unchanged.

## What's new in 0.7.1

- Testing builds include Visuals for previewing clips, editing venue layouts and switching the picture in OBS. Open Visuals next to the display presets. See [Run visuals during a set](manual.md#run-visuals-during-a-set).
- Keyboard & Mouse puts the minimum and maximum volume buttons below each channel fader.
- Dropping a linked track onto a deck follows its current library entry. A missing drop now shows a notice.

- Release builds now include the Pioneer DDJ-FLX4, FLX6 and FLX10 profiles. The FLX10 profile was confirmed on a real unit; FLX4 and FLX6 follow the manufacturer's message lists. When the controller connects, Selecta asks it for the current position of every fader, knob and switch, so the crossfader assign switches and input selectors match the hardware without moving them first.
- Your Beatport streaming playlists from Rekordbox appear under **Beatport** without signing in, with the tracks you already have on disk. Selecta reads Rekordbox's own cache, so a list can be out of date; each one says when it was cached. See [Beatport playlists from Rekordbox](Connections.md#beatport-playlists-from-rekordbox).
- Testing builds: once you sign in to Beatport, every playlist in your account appears under **Beatport** with all its tracks and stays current in the background. **Beatport connection check** in the Beatport settings records what Beatport's service returns, without names, for Help → Diagnostics. Sign-in stays off in release builds until that check passes.

## What's new in 0.7.0

- Download Selecta and its updates from the public [GitHub releases](https://github.com/BITRATE-Labs/selecta-desktop/releases). Each release is signed, and the app checks that signature before it installs anything.
- When an update is ready, a button in the title bar shows it. **Restart to update** closes Selecta and opens the new version. If the new version fails to start, opening Selecta again returns to the previous one.
- Selecta keeps a log file and saves a crash report in **Data/Logs**. **Help → Open logs folder** shows them, and the next launch tells you when a report was saved.
- Release builds hide features that are not yet confirmed: the Pioneer DDJ-FLX4, FLX6 and FLX10 profiles, ASIO output, the SteamVR headset display and Beatport sign-in. MIDI Learn and WASAPI output work as before.
- **B2B** opens a welcome page. Enter your DJ name once, then start a set or join a friend's.
- **Public rooms.** A room owner can list a room. Anyone can join it from **B2B** to listen, with or without a name. A listener with a name can send reactions and ask to play, and the host accepts or declines in the title bar. Everyone needs room 2.9. See [B2B rooms](Rooms.md#public-rooms).

## Can I join this room?

```mermaid
flowchart TD
    A[Paste a room code] --> B{Does the room version work here?}
    B -->|Yes| C[Join with the features both sides support]
    B -->|I need a newer app| D[Help → Version and updates]
    B -->|Older room or missing version| E[Ask the leader for a code from an updated app]
    D --> F[Open the updated app between sets]
    F --> A
    E --> A
```

**Room codes** need the new desktop on each computer. A code replaces the old address-based invitation. Relay version 1 handles pairing. Both encrypted connections then check the mixer protocol before any music moves.

**Room 2.16** lets a DJ who has the same file play their own copy instead of downloading it. The supplier, the room clock and that DJ need 2.16. Everyone else downloads as before, and 2.13 to 2.15 apps can still join.

**Room 2.13** supports eight decks. Every participant needs room 2.13, including the browser listener. Earlier versions use four-deck snapshots and different Beat FX target numbers.

**Room 2.12** adds optional library sharing for admitted DJs. The room clock and both desktops need 2.12 for sharing. Room 2.11 clients can still join a 2.12 room.

**Room 2.11** requires everyone to update, including browser listeners. Each desktop prepares Studio audio locally and reports when it is ready. The room clock coordinates when Studio starts. Prepared audio stays on each computer. While a browser listener is connected, the whole room uses Instant.

**Room 2.10** adds master **Headroom** and **Soft clip**. Every computer in a room mixes the audio itself, so everyone needs the same master chain: a 2.9 app reports that the room needs a newer version.

**Room 2.9** adds listeners from the public room list, requests to play and reactions. Everyone needs 2.9: an earlier app reports that the room needs a newer version, and a 2.9 app reports that a 2.8 room uses an older format. Relay version 2 adds the public list. It keeps the pairing that 0.6.x apps use, on both the old and the new relay address.

**Room 2.8** is the first version with the revised Key Lock. Everyone needs 2.8 or a compatible later mixer. An older mixer can play the same notes at a different pitch, so the version check runs before either computer shares audio.

**Rooms 2.6 and 2.7** work together. A 2.7 leader can send a backup timing message to another 2.7 client on the audio connection. A DJ using 2.6 can still join, play and lead with the original timing messages.

**Room 2.6** adds adjustable upward compression. Earlier versions cap the threshold at −12 dBFS and cannot reproduce the new gain settings. Update both computers and start a new room. Offline recordings and saved profiles keep their previous sound.

Selecta 0.6.4 uses room **2.5** and can still play with 0.6.3 on **2.4**. Shared cursors need a 2.5 leader and two or more DJs using 2.5. A 2.4 client can still mix and record. It skips cursors and may omit input types in recordings.

Rooms older than 2.4 lack the current master EQ and dynamics. A friend using a 2.3 room needs a compatible copy and a fresh invite.

New recordings use replay format 5. Selecta keeps the earlier Key Lock algorithms for formats 2, 3 and 4. Opening a recording leaves the original files untouched.

The app checks the code, both connections, reconnects and leadership changes. A room declares its minimum compatible version. Newer software can speak an older minor version only when both sides support every required feature. App patches and room versions move independently.

## How do updates work?

On a build with a signed channel, **Automatic** is the default for a new profile. A few seconds after your library opens, the app checks once if no deck is playing and you are outside a room. It downloads compatible updates for the **next launch**. If you started playing right away, use **Check now** between sets. A change that could stop you playing with friends needs your approval. **Notify me** checks without downloading. **Off** cancels the pending update and leaves checks to you. You can also choose **Cancel update** before the next launch.

Always open the original `Selecta.exe`. It checks the signature and installed files, then tries the new app alongside the old one. The new version takes over once its window opens. If a first launch fails before that, open the original again to return to the previous version. The library, MIDI settings and recordings stay in the original `Data` folder. Keep a separate backup before moving a portable installation. A rollback cannot undo edits you make to that folder.

## Verification

Run `SelectaTool.exe version` for the versions compiled into that copy. `Verify.ps1` checks the contents of its own folder against the supplied checksums. A checksum list on its own cannot tell you who sent the ZIP.

The signed update path pins a public Ed25519 key and an HTTPS channel in the executable. A signed notice names the app, platform, versions, archive digest and file list digest. The app accepts a fixed set of package files and checks each hash again when loading an installed version. An invite cannot choose the server, program or key. The notice and ZIP are public release files on GitHub. Their signature, not the download address, decides whether the app accepts them. You can still use a copy offline.
