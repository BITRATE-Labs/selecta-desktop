import { controlId } from "../../src/room-link.ts";

const controls = new Map<number, string>();
for (const [i, letter] of [..."ABCD"].entries()) {
  const deck = "Deck " + letter;
  controls.set(controlId("deck" + i), deck);
  controls.set(controlId("channel" + i), deck + " · Channel");
  for (const id of ["overview", "wave", "detail"])
    controls.set(controlId(id + i), deck + " · Waveform");
  for (const [id, label] of Object.entries({
    play: "Play",
    hold: "Cue",
    load: "Track",
    loop: "Loop",
    back: "Back",
    ahead: "Forward",
    fader: "Volume",
    trim: "Trim",
    high: "High",
    mid: "Mid",
    low: "Low",
    color: "Filter",
    pitch: "Tempo",
    range: "Tempo range",
    reset: "Reset",
    sync: "Sync",
    lock: "Key lock",
    prev: "Previous cue",
    next: "Next cue",
    memory: "Memory cue",
  }))
    controls.set(
      controlId(letter.toLowerCase() + "." + id),
      deck + " · " + label,
    );
}
controls.set(controlId("mixer"), "Mixer");
controls.set(controlId("mix.cross"), "Crossfader");
controls.set(controlId("mix.master"), "Master level");
export const surface = (target: number) => controls.get(target);
