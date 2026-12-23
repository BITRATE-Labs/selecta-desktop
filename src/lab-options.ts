export const labFeatures = {
  discover: {
    name: "Discover",
    tier: "Experimental",
    desktop: false,
    description: "Find fresh tracks and untried pairings in Recommended.",
  },
  dropPreview: {
    name: "Drop Preview",
    tier: "Experimental",
    desktop: true,
    description:
      "Hear two tracks together in a separate headphone output without loading a deck.",
  },
  enrichment: {
    name: "Library enrichment",
    tier: "Experimental",
    desktop: true,
    description:
      "Look for missing details in the background. Your edits take priority.",
  },
  deckPresentation: {
    name: "Per-deck controls",
    tier: "Candidate",
    desktop: false,
    description:
      "Choose full or compact controls for each deck, or follow your hardware mappings.",
  },
} as const;
export type LabFeature = keyof typeof labFeatures;
export const labKey = (feature: LabFeature) => "selecta.labs." + feature;
export function labEnabled(
  feature: LabFeature,
  desktop: boolean,
  storage?: Pick<Storage, "getItem">,
  testing = false,
) {
  try {
    if (!desktop && labFeatures[feature].desktop) return false;
    const saved = (storage ?? localStorage).getItem(labKey(feature));
    return saved == null
      ? desktop && testing && labFeatures[feature].tier === "Experimental"
      : saved === "true";
  } catch {
    return false;
  }
}
