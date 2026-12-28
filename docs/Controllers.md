# Controller profiles

Selecta recognizes DDJ-FLX4, DDJ-FLX6, DDJ-FLX6-GT and [DDJ-FLX10](DDJ-FLX10.md) MIDI ports on Windows. Physical response and latency still need testing on each model.

## Connect

Open **File → Controller settings**. Auto-connect uses one recognized controller. If Windows lists several or gives yours a generic name, open **MIDI ports**. Choose the input, select the model if prompted, then choose its light output or **Input only**. **Apply ports** saves the choice. **Auto-detect** returns to automatic selection.

Use **Audio** to choose your sound device and output pairs. Connecting MIDI does not change your audio routing.

## Assign decks and check physical positions

Use **Deck Select → Edit assignments** to set the software deck for each physical hand and mixer channel. Each hand can cycle through its own list of decks 1–8. See [Assigning controller sides to decks](Controller-routing.md) for a four-channel example, room behavior, and how the Catch and Instant indicators work.

## Test the controls

Open **Check controls** and let Selecta stop your decks if it asks. You can see the incoming messages without moving a deck. In **Beat Jump**, tap and release each pad. Check that one press and one release register per pad. The light buttons address two decks on the FLX4 and four on the FLX6 and FLX10. Select **Clear** before finishing. A successful send cannot tell you whether a light came on.

Turn Browse to select a track and press its deck's Load button. In a list sorted by **#**, the next track is then selected. **Select the next track after loading** in Settings, Controller turns this off. Use **MIDI Learn** for [a spare fader or another controller](MIDI%20Learn.md). The replacement takes over from the original. Fader start is off by default.

## DDJ-FLX4

- The default decks are 1 and 2. The pads address the first page of Hot Cue, Pad FX, Beat Jump and Sampler. Shift selects Keyboard, Pad FX 2, Beat Loop and Key Shift.
- Press Smart CFX to turn the current channel effect off or back on. The first press from Off selects Filter. Hold Shift and press Smart CFX to cycle through effects. The lamp stays on while any effect is selected, including Filter.
- In Beat Jump, the default pad pairs jump back and forward by 1, 4, 16 and 64 beats. Press pad 5 to jump back 16 beats or pad 6 to jump forward 16 beats. Shift reverses the direction.
- The Cue/Loop Call arrows follow the same stops as the deck arrows. All marker types are on by default, including auto cues. Choose the stops in **Settings → Decks**. Shift steps through hot cues only.
- Smart Fader has no automatic mixing action. You can assign its button in MIDI Learn.
- The controller uses the same start messages for channel and crossfader moves. Replacing the crossfader also blocks both channels' fader starts.

## DDJ-FLX6 and FLX6-GT

- Deck Select switches to decks 3 and 4 by default. Shift + Sync realigns the follower. The pads address the first page of Hot Cue, Pad FX, Beat Jump, Sampler, Keyboard, Key Shift and Beat Loop.
- In Sampler mode, channel 4's fader and headphone cue control samples. Trim, EQ, Color and fader start for that strip are inactive. Selecta starts in Deck 4 until the switch sends its position. After connecting, move the switch with the fader down.
- Use the normal tempo fader on decks 2 and 3. The manufacturer lists the same shifted address for both, so the profile ignores that combination.
- Both Beat FX groups control Selecta's shared effect. Merge FX, Jog Cutter, SP Scratch, crossfader start and Shift + Memory deletion have no factory action.

For jog screens, dual layers, part controls and the channel meter test, see [DDJ-FLX10](DDJ-FLX10.md).
