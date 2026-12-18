# Selecta

![Selecta on first launch with four decks and an empty library](Design/selecta.png)

Selecta is a four-deck DJ app for Windows. Play offline or go back to back with a friend. Each of you can load music from your own collection and cue it in headphones.

Add a music folder and double-click a track to load it on a free deck. While recording, press the gold flag to mark a moment. In **Recordings**, jump back to the flag to hear the mix or save a clip.

[Playing your first set](START%20HERE.md) · [Controller setup](MIDI%20Learn.md) · [Playing with a friend](Rooms.md)

## Development

[Build on Windows](BUILD.md) for the portable app or installer. The [Rust mixer](engine/src) handles live playback and offline renders. The [desktop](src-tauri/src) connects it to audio devices, MIDI and the [React interface](src).

[Feature list](FEATURES.md) · [Hardware checks](Hardware.md) · [Dependencies and credits](ORIGINS.md) · [Rights notice](LICENSE)
