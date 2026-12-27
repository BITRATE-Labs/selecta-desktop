export const labFeatures = {
  discover: {
    name: "Discover",
    tier: "Experimental",
    desktop: false,
  },
  dropPreview: {
    name: "Drop Preview",
    tier: "Experimental",
    desktop: true,
  },
  controllerBack: {
    name: "Controller Back selects playlist sources",
    tier: "Experimental",
    desktop: true,
  },
  enrichment: {
    name: "Library enrichment",
    tier: "Experimental",
    desktop: true,
  },
  deckPresentation: {
    name: "Per-deck controls",
    tier: "Candidate",
    desktop: false,
  },
} as const;
export type LabFeature = keyof typeof labFeatures;
export const labAvailable = (feature: LabFeature, desktop: boolean) =>
  desktop || !labFeatures[feature].desktop;
