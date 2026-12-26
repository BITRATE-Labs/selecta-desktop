# Four decks and a split library

## Revisit after the next two-DJ rehearsal

**Can the DJ trust a delayed jump?** Two seconds is a provisional ceiling from the moment the room clock receives a playing seek. At 174 BPM that is almost six beats. A longer wait can land in a different musical passage. If the DJ would rather miss the jump, use **Settings → Decks → Advanced → Wait for room audio → Always confirm**.

On a cold transfer, try the first drop, the preceding full phrase, a saved mix, and a random point. Repeat while synced and with stems preparing. Include a slow peer, an immediate second click elsewhere, and a handoff. Compare the time to ready, number of retries and missed entries, and whether the jump surprised either DJ. Any automatic jump after expiry, cancellation or a deck change is a bug. Verify that the current passage stays audible when the destination is missing.

At the next defaults review, record the result here. Shorten the window or require confirmation if late entries disrupt a mix. If most retries concern the same musical positions, fix their preparation order before adding another setting. Keep the two strips only if DJs can distinguish available audio from prepared stems in a crowded layout.

**Keep the drops, cue and master visible while choosing another track.** Stacked opens first. The two central channels belong to decks 1 and 2. The outer channels control 3 and 4. Two side-by-side library panes let a DJ keep a shortlist on one side and search on the other.

    STACKED                               SPLIT
    File  View  Decks  Library ...        File  View  Decks  Library ...
    1 ────────────│───────────            1 detail   mixer   2 detail
    2 ────────────│───────────            1 controls   ↑     2 controls
    3 ────────────│───────────            3 detail   phones  4 detail
    4 ────────────│───────────            3 controls   ↓     4 controls
    1 controls  mixer   2 controls        ─────── resize ─────────────
    3 controls  phones  4 controls        lists / tracks │ lists / tracks
    ───────── resize ─────────────        ─────────────────────────────
    lists / tracks │ lists / tracks      lists / tracks │ lists / tracks

I tried the 174 BPM double with both arrangements. Stacked made it easier to compare kicks during the eight bars of overlap. Split put the moving lane next to each deck's Play button. Browse left more room for tracks. The narrow overview in each deck still lets you jump to a phrase.

## Mixing and trying again

```mermaid
flowchart TD
    A[Open offline] --> D[Four decks and the last layout]
    B[Join a private set] --> D
    D --> L[Split the library and search each pane]
    L --> P[Load a stopped deck and mix by hand]
    P --> L
    P --> M[Right-click a section or open Layout]
    M --> P
    P --> S[Finish a take with Replay enabled]
    S --> T[Takes]
    A --> T
    T --> R[Review a deck entry and its bass changes]
    R --> F[Mark a favorite]
    F --> R
    R --> H[Mix it again offline at the saved cues]
    H --> P
```

## What changed in the reviews

- **Finding the right controls.** The early layout gave the countdown more space than the channel faders. Play and Hold Cue now have large, distinct rings. The headphone button sits on its channel. The countdown appears when linking marks and closes with one click. Quantize stays out of the default layout.
- **Browsing under load.** In a background window a focused search box once left the wrong pane active. The highlighted pane now follows focus, typing, clicking and keyboard selection. The test repeats the same focus change and checks the actual edit loaded onto deck 4.
- **Seeing all four decks.** An early compact view clipped a fader value. I checked bounds and covered controls in the normal and small Windows views, then read the recorded frames. Narrow shelves move BPM and key into the filter button. At 1011 × 651, the first four-pane pass clipped the DJ plays heading and tempo range. Resizing the playlist column and tightening the default fields kept both visible. Smaller panes show fewer rows. Drag the divider up or use Browse for a longer list.
- **Reading a take.** Disabled sliders in review once acquired a grey native overlay. They now keep their saved positions visible. The lower lanes show entry gaps independently of the last paint.
- **Changing the desk.** Each view remembers its own controls, deck colors, wave detail and mixer options. A section opens its own tab on right-click. The browser remembers its split, searches, filters and sort order across views and restarts. Resetting a view leaves the playing audio alone.

- **Matching the pad under your finger.** Cue sits above Play. All eight actions are labeled. The top row of Beat jump moves 1 and 4 beats in either direction. The bottom row moves 16 and 64. Labels change with the bank. The test clicks every slot and verifies exact movement without starting playback. A physical controller is still needed to assess feel.
- **Reading a busy mix.** The seconds clock omits fractions. Four lights count through the bar. Blue, orange and white identify lows, mids and highs on every deck. Each track keeps its deck-colored stripe. The controls show values on hover or focus. Turn on persistent values to see everything.
- **Reading the knobs.** Twenty labels competed with the four meters. I compared full names, one set of labels between each pair and no idle text. Shared labels keep the EQ rows recognizable at a glance. A warm bronze cap identifies Trim, three dark caps are High, Mid and Low, and a silver cap is Color. Hover or focus reveals the full name and value. The row labels sit in the space between channels, outside the controls. DJs who prefer to work by position can hide them. Full names help when learning the strip.
- **Finding the filter.** A silver Color knob follows Trim, High, Mid and Low on every channel. The smaller crossfader leaves room for one shared selector. A knob at center passes the dry signal. While a friend uses a playing channel's effect, the selector stays locked for the other DJ. Two different Color selections cannot run at once. Beat FX runs independently.
- **Keeping your own cues.** Each pane pairs a playlist tree with a track list. The [library decisions](Library-and-pads.md) explain which changes follow an XML refresh and how to reveal an imported cue after saving your own on the same pad.

These were local interaction and visual reviews against the brief, using the running Windows build and its own recordings. They did not involve outside DJs or material from other products.

## Controller review, December 15

The first effect panel opened across the faders. Moving it below the mixer at a normal window height kept the knobs and meters visible while changing depth. The smaller view can open it to the side. The selector next to the crossfader shows when it is on. Additional pad banks share the existing eight positions. The page button changes the labels without adding a second grid.

In the packaged window I checked a rapid Browse and Load sequence, a blocked load over live audio, layer changes while touching the jog, jog calibration, the two jump pages and the new performance modes. The MIDI panel separates persistent controller options from replacement bindings. The one-turn counter shows the chosen deck so a second wheel cannot accidentally add to its measurement. Hardware feel and whether the jog screens interpret every outgoing message as expected remain open.

## Controller setup and parts, December 15

Two controls need different kinds of confirmation. A pad tap should be testable without moving a track. A part transfer changes what the audience hears. The MIDI panel handles the first task. For the second, the deck’s three-line button names the receiving layer and shows when it is unavailable. The mixer keeps the receiving fader and EQ where the DJ put them.

```mermaid
flowchart TD
    A[Open MIDI] --> B{Correct device?}
    B -->|No| C[Choose ports and apply]
    C --> D[Check controls with decks paused]
    B -->|Yes| D
    D --> E[Tap each pad in Beat Jump]
    E --> F{One press and release each?}
    F -->|No| G[Inspect raw messages or save log]
    G --> E
    F -->|Yes| H[Finish check and choose audio pairs]
    H --> I[Test cue with fader closed]
    I --> J[Start a track and choose an available layer]
    J --> K[Move Drums and listen to each layer]
    K --> L[Review Parts and layers in a saved take]
```

The silent check uses the same native decoder as playing, with a separate pressed-button state and no MIDI Learn bindings. The eight tiles read the user's current jump sizes. Their layout matches the active page, including reversed jumps with Shift. A held pad and a complete release have different labels. A control test cannot establish when a speaker made sound.

Review covered a simulated USB connection, the port picker, the two-page test, mic routing, layer transfers and both clients after reconnect. In the panel review a raw message list alone made rapid pad releases hard to count. The separate Beat Jump view keeps the most recent page visible between taps. This review used the local build and the supplied interaction preferences. No device feel or outside user test is implied.

## Playing view and rooms, December 16

A DJ reading a double looks right of the playhead. The previous zoom buttons covered exactly that part of the incoming waveform, so both playing views now keep zoom in the footer. A short fade on the common mixer labels removes the visible ledge above Trim. Empty decks have a single load action and a small tempo placeholder. Entering a target tempo reveals a range menu without moving the other pane.

The mode selector and eight pads now sit in one bank, separated from transport and marks. **Decks → Sampler** opens the same editor as the pad bank. Start from a deck playhead or a file, choose both edges on the edited grid, listen, then assign a pad. In a room this last step explicitly shares the cut. The everyday controls stay available without opening the editor.

The room opens on people and decks. Copying an invite takes one button. Network counters live under **Connection details**. **Owner** and **Moderator** control membership. **Leader** tells you which computer to leave on. The room no longer asks the group to select one recording.

The [display checks](../Tests/displays.py) use a running mix. The trials exposed clipped artist rows at larger text sizes, tight transport and pad buttons in short decks, and a library with no visible song at combined high display and text scale. Sizes now account for the available height. In the shortest library the same tools sit beside the playlists. A separate [SteamVR view](Display.md) uses a locked, read-only panel, with an optional two-deck layout for larger titles. Physical readability and hand interaction still need equipment.

## Finding the cue while a double is playing

In one version I placed **To cue** and **To drop** above the pad shortcuts. It keeps the time readout quiet and makes the targets tall. On narrow decks it squeezed the tempo source and Key Lock onto a single row. In the other I put the shortcuts beside the clock, directly above the track overview. This gives the pad bank more width and lets the tempo buttons stack beside the fader. The colored flags tie the jumps to their positions. The round Cue button above Play is for holding a preview.

I chose the clock position for the default and kept both placements under **Layout → Decks**. In the [Windows comparison](../Tests/deck-tools.py) a DJ can choose a source by title without enabling Sync, change a running deck’s tempo source, move to a mark and nudge in either direction. The check also covers keyboard focus, clipped controls after resizing, and hidden pads. The jump controls stay outside the scrub area.

## Set the tempo while choosing the next track

Moving a tempo fader a few pixels used to cover much of its range. The old layout put the range and tempo actions above a short rail. Moving the range to the top of a full-height column leaves the rail free down the right side of each deck. **Sync** and **Key Lock** stay together. Hold Shift before dragging for a fine move.

The four channel faders start and end at the same height. The handle positions can be different. Moving the headphone buttons beside the channel numbers made room below the Color knobs without shrinking the library. [Travel checks](../Tests/faders.py) measure every rail, sample the hit targets from top to bottom and check that a follower cannot move the shared tempo.

```mermaid
flowchart TD
    A[Load an edit] --> B{How do you want to mix?}
    B -->|By ear| C[Set range and drag tempo]
    C --> D[Hold Shift for a fine adjustment]
    B -->|Sync| E[Choose the source and enable Sync]
    D --> F[Listen with channel cue]
    E --> F
    F --> G[Press Play and bring the channel up]
    G --> H[Browse the next playlist]
```

For a larger library, drag either divider in the stacked view. The waveform area gives up height first. The channel and tempo rails keep their travel. Lock the layout to hide the handles. The measured layouts (`outputs/v0.5.4/Evidence/Player/faders/travel.json`) include the number of visible tracks, hit-test misses and the height of each rail.

## Finding a Beatport copy from a playlist

The quickest path starts on the unavailable row. Open the copy chooser there, check the artist and edit, then return to the same playlist. **Library → Beatport** is the second entry point for a folder or a batch. Both use the [same file checks and return path](Connections.md#use-a-beatport-track).

I compared a separate account-first flow with fixing the row in place. The [Behance purchases flow](https://mobbin.com/flows/d5c9bd01-8791-4db5-af2c-32bbed0201b5?tab=screens&utm_source=other&utm_medium=ai-assistant&utm_source_platform=mcp) offers recovery both from the account and from an individual purchase. The [Skillshare download flow](https://mobbin.com/flows/ab8460bf-2911-46ce-b672-13943941079d?tab=screens&utm_source=other&utm_medium=ai-assistant&utm_source_platform=mcp) identifies the file before leaving the item. Neither flow verifies the recording on disk or handles two edits with the same name.

For this player I kept the account optional. The [desktop test](../Tests/beatport.py) starts on a missing row while signed out, checks two candidate recordings even at 1280 × 720 with 125% scaling, then saves a playlist using an offline service. A repeated row stays selected independently. A link or completed download never sends a load or Play command. A friend’s audio and the current mix stay put.
