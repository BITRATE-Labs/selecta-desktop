# Find a double and build the next crate

Use the [local tool](Local%20tool.md) to find passages where two exact edits reached the master together. Choose the passages you like, then ask an agent to put those tracks in a playlist in order. The tool leaves live controls alone.

## How do I save the parts I liked?

```mermaid
flowchart TD
  A[Press Record and play a set] --> B[Finish recording]
  C[Open Recordings] --> D[Review locally]
  B --> D
  D --> E[Jump to either entry]
  E --> F[Listen and note what worked]
  F --> G[Save a favorite or try again]
  G -->|Mix it again| J[Press Play at the saved cues]
  J --> B
  G -->|Keep| H[Ask for a playlist preview]
  H -->|Revise| H
  H -->|Apply| I[Open the local playlist]
```

The desk opens with recording off. **Record** saves both the master WAV and a replay unless you choose one format in **Session → Recording settings**. The replay shows who cut the bass. The WAV lets you listen even if you no longer have a friend’s edit. **Mix it again** starts a new offline replay at the saved cues and waits for Play. You need the exact local music to retry.

The important distinction is between what happened and what sounded good. Use measured post-fader passages with the master open. Exclude cue-only play. Keep the gap if a DJ closes and reopens a channel. Describe source positions using the saved grid for that exact edit. A beat jump, loop or grid correction can put a different part of a song under the same overlap. Keep both positions and the action that changed them.

Use a DJ's notes and favorites as explicit feedback. A double that lasted eight bars could be a keeper or an accident. Later recommendations should offer the original entry, the phrases involved, the notes and a way to replay the evidence. Leave room for a DJ to say that a pairing works only in one direction or with a specific bass swap.

## What can an agent change?

**SelectaTool** works on an offline Windows copy. It can search a library, inspect a set, find pairs and source positions, and create, reorder, edit or remove a local playlist. Preview a proposed edit before applying it. If the playlist changed since the preview, reload it and show the new order. Linked playlists stay read-only and can be copied into a native list.

A local MCP can later expose these same operations. An agent needs no room invitation, network listener or access to audio files to answer a history question. Keep transport out of the initial tool. If live control earns its place, it must go through the same ownership checks, edit checks and deliberate Play gesture as the desktop. A controller must never gain the test harness's ability to inject a stall, simulate a disconnect or schedule a rehearsal.

## What does a private room already cover?

Each DJ can bring a different collection and record independently. One participant’s computer coordinates the clock. The leader can move it to another DJ mid-mix. A Cloudflare Worker pairs encrypted connections by code. The leader and the other DJs run the audio engine locally. The room has an owner, optional moderators, participant votes and a new code after a removal. [Rooms.md](Rooms.md) covers these controls and the limits of planned handoffs.

Unexpected loss of the active computer is a separate problem. A future recovery scheme should demonstrate that two disconnected groups cannot both resume as the same clock, then disagree about which song was playing.

## What can I see in VR?

[Headset display](Display.md) shows a read-only native SteamVR overlay. A later hands-on mode could try touch and pinch while keeping panel movement locked separately. Check readability, controller access and accidental touches with a headset before making any gesture a default.

## How could a VRDex OpenDeck room work later?

The [current connections](Connections.md) cover public VRDex profiles and lineups, credited sets on the test site, selected Selecta playlists and private copies of authorized Group files. World control and streaming remain proposals. A DJ could open a room in a browser or the desktop. A compatible world and the desktop would pair using a room code. In another world, a VRDex link could open a hosted player and arrange delivery through a CDN when the DJ chooses to stream. Make the live state and the sending computer clear before any audio leaves the machine.

```mermaid
flowchart TD
  A[Start or join a room] --> B[Enter a code]
  B --> C{World supports pairing?}
  C -->|Yes| D[Connect the world]
  C -->|No| E[Open the hosted player link]
  D --> F[Listen or join the queue]
  E --> F
  F --> G[Accept a deck handoff]
  G --> H[Mix and pass the deck on]
  H --> F
```

Keep the public player separate from the private deck invitation. A listener should be able to see the current tracks and selected moments without gaining mixer access. Start with a small now-playing display that can work beside OBS. Keep open the option of a built-in VJ system and an independent visual output.

A self-running public room needs a fair queue, timeouts for absent DJs and recovery when someone leaves. Test whether the private room’s voting rules work in small public rooms and how to handle coordinated abuse or repeated joins. A room code alone should never grant control of the active output.

## What belongs in each service?

The [local export](Connections.md) lets a DJ label selected audible entries for a VRDex tracklist. The DJ can save a JSON file or copy the same reviewed text to paste into the site. Publishing that tracklist or a link to the recording is a separate choice. No recording leaves this build automatically.

If cloud backup becomes useful, upload the audio once and assign it a stable recording ID. A retry should find the existing file. Selecta could analyze its tracks and phrases. With the DJ’s permission, VRDex could display the recording alongside the event, performer credits and selected timeline. Removing a public link should leave the private backup alone.

A higher-quality copy might be a different edit. A future Selecta comparison could suggest an alternative before the track loads. Keep the original by default. Preview the suggested edit and check both ends and every section for cuts, silences and drift. A time shift has to carry the rate at which it was measured. Apply any accepted change to one shared source before cueing. Switching a single participant during a live track would spoil the shared mix.

[Beatport](Connections.md#use-a-beatport-track) can open local playlists, check a browser download folder and preview recordings without account access. Beatport’s own sign-in page opens in a window using a borrowed client ID. Ask Beatport for a registered application with the return address `http://127.0.0.1:41769/beatport`. Set it as `SELECTA_DESKTOP_BEATPORT_CLIENT_ID` when building and sign-in moves to the system browser. The next check needs an interactive Beatport sign-in with a consenting test account. Verify catalog, playlists, eligible downloads, cancellation and reconnect before describing them as live. A service listing alone cannot play on a deck.

## What can a listener see?

**Started.** An owner can list a room publicly. Anyone can join it from the list as a listener, ask to play and react. Rooms stay private by default and listing is a separate decision. [Rooms.md](Rooms.md#public-rooms) describes the minimum version. Listeners still receive the full room traffic rather than one program feed, and a listing is capped at eight listeners.

```mermaid
flowchart TD
    A[Public listing or watch link] --> B[Watch the finished mix]
    B --> C[Ask to join]
    C --> D{Owner or moderator approves?}
    D -->|No or timed out| B
    D -->|Yes| E[Accept a performer invitation]
    F[Direct invitation from a moderator] --> E
    E --> G{Invitation valid and audio ready?}
    G -->|No| B
    G -->|Yes| H[Join as a DJ with no deck assigned]
    H --> I[Take a free deck or accept a handoff]
    H -->|Leave the lineup| B
    I -->|Leave the lineup| B
```

Use one program feed for listeners. They receive the finished output and any track labels the DJs choose to share. A slow viewer or a failed broadcast must leave the private mix running. Keep source files, preload traffic, headphone cue, DJ cursors, room credentials and live controls off the public connection. Stop listing and delivering the program when the owner goes private.

Approval gives one person a short-lived, single-use invitation. Exchange it for a separate performer connection. Recheck that the room is open, the invitation is current and the person can still join. Revoke that access when they leave the lineup or are removed. Changing the clock leader should never change who can admit people.

Open questions include who can publish a shared set, how delayed the listener feed should be, how to revoke access and who covers delivery costs. Test listener mode independently before opening a room to the public.

## What happens when I close the window?

Close still exits Selecta. If background processing becomes optional, show what is still running and give people a way to quit from the tray. A separate video output for OBS could show the decks and selected room activity while hiding private controls. The audio feed works independently.

## Can a DJ trust a delayed jump?

A playing seek in a room waits at most two seconds, almost six beats at 174 BPM, and can then land in another passage. After the next set with two DJs, compare time to ready, retries and missed entries. Shorten the window or make **Always confirm** the default if late entries disrupt a mix.
