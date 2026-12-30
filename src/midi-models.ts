// Profile IDs are also used by saved MIDI ports and audio driver preferences.
// The FLX6-GT identifies as an FLX6 and shares its controls.
export const midiModels = [
  "FLX4",
  "FLX6",
  "FLX10",
  "FLX2",
  "GRV6",
  "400",
  "1000",
  "XDJ-AZ",
] as const;
export type MidiModel = (typeof midiModels)[number];

const channels: Record<MidiModel, 2 | 4> = {
  FLX4: 2,
  FLX6: 4,
  FLX10: 4,
  FLX2: 2,
  GRV6: 4,
  "400": 2,
  "1000": 4,
  "XDJ-AZ": 4,
};
export function midiDecks(model?: string | null) {
  return model && Object.hasOwn(channels, model)
    ? channels[model as MidiModel]
    : 0;
}
export function midiModelLabel(model: string) {
  if (model === "XDJ-AZ") return model;
  return model === "FLX6" ? "DDJ-FLX6 / GT" : "DDJ-" + model;
}
export function preliminary(model: MidiModel) {
  return (
    model === "FLX2" ||
    model === "GRV6" ||
    model === "400" ||
    model === "1000" ||
    model === "XDJ-AZ"
  );
}
