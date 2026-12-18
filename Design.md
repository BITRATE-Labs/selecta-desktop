# Finding the second entry

The challenge was to see both drops, hear deck 2 privately and keep an eye on the master while choosing another track. These initial sketches used the original brief’s A and B labels. Those are decks 1 and 2 today.

    1    [ A wave | countdown | B wave ]
         [ library | cue bus | master ]
         [        deck controls       ]

    2    [ A wave + drop ][ B wave + drop ]
         [ A strip       ][ B strip       ]
         [ phones | wait | live master    ]
         [ search and scrolling library   ]

I walked through the 16-bar wait, closed B preview and bass trade on both sketches. In the first, the faders sit below the part of the screen I need for monitoring. The second kept both drops and both output meters in view through the 174 BPM exercise. It also spent too much space on the countdown.

## What changed with four decks

The requested four-deck layout keeps the browser below the instruments. All four moving waveforms share a playhead. Decks 1 and 2 sit above 3 and 4. The central mixer places the first two bass controls beside the master and headphone meters. The breakdown and pictures are in [the layout review](Design-Review.md).

A transport button starts or pauses playback. The Cue ring plays from the cue for as long as it is held. The headphone icon selects a private signal. The row of channel meters shows what each open fader contributes. The master scale is the final output. These controls stay in the same place while a DJ searches any pane.

**Link marks** saves a pair by exact edit and shows the wait between their cues. The DJ can hide the count, change the pair or ignore the marks. A jump or a loop changes the wait. No mark starts a deck.

**Play starts when you press it.** Quantize is optional, hidden and off by default. With Quantize on for deck 2, press Play during beat four of deck 1 to bring deck 2 in on beat one. A late press over a network may arrive on the following beat. Each DJ chooses this separately for the decks they control.

## Why review has two readings

The same controls show the last frame seen by the DJ. **Measured sound** shows what reached the mixer. In a delayed-window test deck 2 was already audible while its displayed fader was still down. The two readings preserve that difference. The entry lanes keep the closed four bars visible. Marking a favorite changes the collection. Trying again creates a separate offline take at the saved cues.

## Implementation decision and sources

The confirmed stack is Tauri 2 on Windows with React and TypeScript. A standalone Rust library owns the sample clock, mixing and transport. The live clients and test renderer call it directly. The host runs a small WebSocket service inside the app. The superseded .NET scaffold was retired before writing any mixer or UI code.

The supplied brief and the user's revisions set the product scope. An automatic startup summary exposed unrelated DJ project names and status. No other conversations, DJ product source trees, layouts, screenshots, tests, mappings or music were retrieved or used for this build. The requested XML and hardware work used the manufacturer's documentation for exported fields and for the physical COLOR knob and button labels. Manufacturer documentation mentions associated software. The Camelot compatibility check used the published key relationships listed in the origins file. The native DDJ-FLX10 profile uses only AlphaTheta's E1 MIDI interface specification. After the native controls were implemented, a search for setup details on the manufacturer's site returned a short excerpt from an application-specific mapping diagram. I did not open the result or use it. All other bindings come from Learn. See [origins](ORIGINS.md) for third-party libraries.
