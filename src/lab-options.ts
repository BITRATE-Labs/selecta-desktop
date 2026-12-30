export const labFeatures = {
  deckPresentation: {
    name: "Per-deck controls",
    tier: "Candidate",
    desktop: false,
  },
} as const;
export type LabFeature = keyof typeof labFeatures;
export const labAvailable = (feature: LabFeature, desktop: boolean) =>
  desktop || !labFeatures[feature].desktop;
