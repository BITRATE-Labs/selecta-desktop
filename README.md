# Selecta

![Selecta on Windows with four decks loaded, three playing and two library panes](Design/selecta.png)

Selecta is a four-deck DJ app for Windows. Play offline or go back to back with a friend. Each of you can load music from your own collection and cue it in headphones.

## Try a double

The portable build includes an example at 174 BPM. Open **Recordings**, choose **Orchard × Wire** and click **Review**. Select deck 2 to hear it come in twice. The gap shows when the fader went down.

Use **Try again** to load the same tracks at their starting cues. You decide when to press Play. While recording, press the gold flag to mark a moment you want to hear again.

[Playing your first set](START%20HERE.md) · [Controller setup](MIDI%20Learn.md) · [Playing with a friend](Rooms.md)

## Development

[Build on Windows](BUILD.md) for the portable app, installer and generated practice tracks. The [Rust mixer](engine/src) handles live playback and offline renders. The [desktop](src-tauri/src) connects it to audio devices, MIDI and the [React interface](src).

[Feature list](FEATURES.md) · [Hardware checks](Hardware.md) · [Dependencies and credits](ORIGINS.md) · [Rights notice](LICENSE)
