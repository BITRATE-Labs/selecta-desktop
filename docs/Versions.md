# Playing together across versions

Open **Help → About Selecta**. The app number tells you which fixes you have. **B2B → Connection details** has the room number, which tells you whether you can play together. The 0.6.0 installer and 0.6.1 previews require a one-time manual upgrade. Every Windows build checks the public [GitHub releases](https://github.com/BITRATE-Labs/selecta-desktop/releases) and accepts only a release signed with the key built into it.

With automatic updates on, Selecta checks at launch. If it finds an update, the window opens while Selecta downloads it. Starting with 0.8.2, this window includes the release summary. An update found later appears in the top right. Click it to see progress and choose when to restart. Selecta waits to start an automatic download while you play, record, stream directly or use a room.

For 0.8.0 and later, open **Help → What’s new** in Selecta. It shows every update since you last read the notes, with older versions folded below. Select **Undo** beside a changed setting to bring your previous choice back.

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
- When an update is ready, a button in the title bar shows it. **Update and restart** there closes Selecta and opens the new version. If the new version fails to start, opening Selecta again returns to the previous one.
- Selecta keeps a log file and saves a crash report in **Data/Logs**. **Help → Open logs folder** shows them, and the next launch tells you when a report was saved.
- Release builds hide features that are not yet confirmed: the Pioneer DDJ-FLX4, FLX6 and FLX10 profiles, ASIO output, the SteamVR headset display and Beatport sign-in. MIDI Learn and WASAPI output work as before.
- **B2B** opens a welcome page. Enter your DJ name once, then start a set or join a friend's.
- **Public rooms.** A room owner can list a room. Anyone can join it from **B2B** to listen, with or without a name. A listener with a name can send reactions and ask to play, and the host accepts or declines in the title bar. Everyone needs room 2.9. See [B2B rooms](Rooms.md#public-rooms).

## Can I join this room?

```mermaid
flowchart TD
    A[Paste a room code] --> B{Does the room version work here?}
    B -->|Yes| C[Join with the features both sides support]
    B -->|I need a newer app| D[Help → About Selecta]
    B -->|Older room or missing version| E[Ask the leader for a code from an updated app]
    D --> F[Open the updated app between sets]
    F --> A
    E --> A
```

**Room codes** need the new desktop on each computer. A code replaces the old address-based invitation. Relay version 1 handles pairing. Both encrypted connections then check the mixer protocol before any music moves.

**Room 2.26** matches track loudness. The gain of each track is part of the shared deck, so every computer mixes it at the same level. Everyone needs 2.26, including browser listeners.

**Room 2.22** ships with Selecta 0.8.2. A playing deck can take over as tempo master with its fader down when the previous master is paused. Hot cues can start playback, waveform drags can carry their final position, and each DJ chooses whether jogging releases Sync. Rooms can assign decks on join and share master processing and a history of arrivals and departures. DJs on Windows can grant separate permissions to add tracks or reorganize a playlist for the current room. Use 2.22 on the clock, desktop and browser together. Older recordings keep their original gesture timing.

**Room 2.20** came with Selecta 0.8.1. Every computer in a room mixes the audio itself, so everyone must follow the same Sync rules. Shared playlists list tracks their owner has not opened yet, with new messages. A DJ joining from a browser gets earlier moves from the room clock to reproduce the same mix. The clock also sends the audience mic to everyone at the same point in the music. Everyone needs 2.20, including browser listeners. An older copy is told that the room needs a newer version, and a 2.20 copy says so when the host’s Selecta is older.


New recordings use replay format 11, which compresses the replay files as they are written. Format 10 added the loudness gain each track played with. Older recordings play without one and keep their original rules for Master, Key Lock and Sync. Opening a recording leaves its files untouched. Selecta packs only recordings of format 11 and later by itself.

The app checks the code, both connections, reconnects and leadership changes. A room declares its minimum compatible version, which goes up whenever the mix changes. App patches and room versions move independently.

## How do updates work?

Selecta checks for updates when it opens and every 30 minutes while it runs. If the launch check finds a new version, a window opens as soon as the decks are available. **Not now** closes it and lets an automatic download finish. **Don’t ask again** hides the window on future launches. You can untick it in the same window later.

An update found later appears only in the top right. The same goes for a first run, starting a room, playing music or recording. The button shows the version, download progress and when the update is ready. It always opens the update window.

**Update and restart** goes all the way to the new version. The window shows the download with its size, the check and the install, then counts down from 5 and restarts. **Restart now** skips the rest of the countdown. **Cancel** ends it at any step and keeps a finished download for the next time. You can close the window meanwhile; it comes back for the countdown.

Selecta never restarts while a deck plays, a stream is live, sound goes to OBS, a recording runs or somebody else is in your room. The window then says what it waits for, such as **Restarts when the music stops**, and the countdown starts when that ends. It stops again if something starts. While a stream is live or others are in your room the download waits too. A recording in the background ends five minutes after the music.

If a step fails, the window names it and offers **Try again**. The version you have keeps running.

The new version opens in the same place, with [the same decks](manual.md#after-a-crash-or-a-restart). If you start a room when Selecta opens, that room opens first. **Updated to** and the version stay in the title bar until you open **What’s new**.

Choose your policy in **Help → About Selecta**.

- **Automatic** is the default on builds with a signed update channel. Downloads wait until playback and recording have stopped and you’re outside a room. Compatible updates take effect on the next launch. If an update changes which rooms you can join, Selecta downloads it but waits for you to choose **Update and restart**.
- **Notify me** checks for updates and leaves the download to you.
- **Off** cancels the pending update and leaves checks to you.

To update from **About Selecta**, choose **Update and restart**. **Update on next launch** downloads the update without restarting, and **Restart** appears once it’s ready. Cloud transfers continue after the restart.

Use **Cancel update** to keep the current version on your next launch.

Always open the original `Selecta.exe`. It checks the signature and installed files, then tries the new app alongside the old one. The new version takes over once its window opens, and removes the earlier updates. The original program stays, because it starts the others. If a first launch fails before that, open the original again to return to the previous version. The library, MIDI settings and recordings stay in the original `Data` folder. Keep a separate backup before moving a portable installation. A rollback cannot undo edits you make to that folder.

## Verification

Run `SelectaTool.exe version` for the versions compiled into that copy. `Verify.ps1` checks the contents of its own folder against the supplied checksums. A checksum list on its own cannot tell you who sent the ZIP.

The signed update path pins a public Ed25519 key and an HTTPS channel in the executable. A signed notice names the app, platform, versions, archive digest and file list digest. The app accepts a fixed set of package files and checks each hash again when loading an installed version. An invite cannot choose the server, program or key. The notice and ZIP are public release files on GitHub. Their signature, not the download address, decides whether the app accepts them. You can still use a copy offline.
