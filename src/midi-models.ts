// Profile IDs are also used by saved MIDI ports and audio driver preferences.
// The FLX6-GT identifies as an FLX6 and shares its controls.
export const ddjModels = [
  "FLX4",
  "FLX6",
  "FLX10",
  "FLX2",
  "GRV6",
  "400",
  "1000",
] as const;
export const denonModels = [
  "MC7000",
  "MCX8000",
  "MC6000MK2",
  "DN-MC6000",
  "PRIME4",
  "PRIME4+",
  "SCLIVE4",
] as const;
export type DenonModel = (typeof denonModels)[number];
export const midiModels = [...ddjModels, "XDJ-AZ", ...denonModels] as const;
export type MidiModel = (typeof midiModels)[number];

export function isDenon(model?: string | null): model is DenonModel {
  return denonModels.some((m) => m === model);
}
export function midiDecks(model?: string | null) {
  if (!midiModels.some((m) => m === model)) return 0;
  return model === "FLX4" || model === "FLX2" || model === "400" ? 2 : 4;
}
export function midiModelLabel(model: string) {
  if (isDenon(model))
    return (
      "Denon DJ " +
      model.replace("PRIME4", "PRIME 4").replace("SCLIVE4", "SC LIVE 4")
    );
  if (model === "XDJ-AZ") return model;
  return model === "FLX6" ? "DDJ-FLX6 / GT" : "DDJ-" + model;
}
export function preliminary(model: MidiModel) {
  return (
    model === "FLX2" ||
    model === "GRV6" ||
    model === "400" ||
    model === "1000" ||
    model === "XDJ-AZ" ||
    isDenon(model)
  );
}

export function denonSetup(model: DenonModel) {
  switch (model) {
    case "MC7000":
      return "Select the connected USB port and set each channel to USB.";
    case "MCX8000":
    case "MC6000MK2":
      return "Set each channel you want to control to PC.";
    case "DN-MC6000":
      return "Use PC MIX and MIDI channels 1 to 4. Set the outer strips to MIDI and the middle pair to USB/MIDI.";
    default:
      return "Choose Computer Mode on the controller. Use the Control Surface MIDI port if several ports appear.";
  }
}
