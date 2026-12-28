// These are the mixer's existing pass numbers. The gaps are deliberate.
export const MELT = 1,
  TEAR = 2,
  DISSOLVE = 3,
  THROUGH = 6,
  POUR = 7,
  SHATTER = 8,
  MOSH = 9,
  TWIN = 10;
export const transitions = [
  [MELT, "Melt"],
  [TEAR, "Tear"],
  [DISSOLVE, "Dissolve"],
  [THROUGH, "Fly through"],
  [POUR, "Pour"],
  [SHATTER, "Shatter"],
  [MOSH, "Datamosh"],
  [TWIN, "Twin drop"],
] as const;
export const glitches = [
  [1, "RGB split"],
  [2, "Block repeat"],
  [3, "Tile grid"],
  [4, "Vertical roll"],
] as const;
export const sceneBeats = [1, 2, 4, 8, 16];
export const takeBeats = [0, 0.5, 1, 2, 4];

/** Omitted lists use the Director's normal rotation. An empty list disables it. */
export type SceneMix = {
  transitions?: number[];
  glitches?: number[];
  beats?: number;
  takeBeats?: number;
};

export function validSceneMix(value: unknown): value is SceneMix {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const mix = value as SceneMix;
  const list = (
    items: unknown,
    choices: typeof transitions | typeof glitches,
  ) =>
    items === undefined ||
    (Array.isArray(items) &&
      items.length <= choices.length &&
      new Set(items).size === items.length &&
      items.every((item) => choices.some(([id]) => id === item)));
  return (
    list(mix.transitions, transitions) &&
    list(mix.glitches, glitches) &&
    (mix.beats === undefined || sceneBeats.includes(mix.beats)) &&
    (mix.takeBeats === undefined || takeBeats.includes(mix.takeBeats))
  );
}
