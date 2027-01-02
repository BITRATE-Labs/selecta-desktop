export type Presentation = "compact" | "full";
export type Preference = Presentation | "auto";
const axes = ["fader", "trim", "low", "mid", "high", "pitch"];

export function readPresentation(saved: string | null): Preference[] {
  let entries: unknown;
  try {
    entries = saved && JSON.parse(saved);
  } catch {
    /* Ignore malformed device preferences. */
  }
  return Array.from("abcdefgh", (_, i) => {
    const mode = Array.isArray(entries) && entries[i];
    return mode === "full" || mode === "compact" ? mode : "auto";
  });
}

/** Auto keeps the layout's tempo fader, and adds one to a deck in full. */
export const showsTempo = (
  preference: Preference,
  presentation: Presentation | undefined,
  layout: boolean,
) =>
  presentation === "full" ||
  (layout && (!presentation || preference === "auto"));

export function deckPresentation(
  i: number,
  preference: Preference,
  targets: ReadonlySet<string>,
): Presentation {
  if (preference !== "auto") return preference;
  // One learned fader doesn't replace the rest of the on-screen mixer.
  return axes.every((axis) => targets.has("abcdefgh"[i] + "." + axis))
    ? "compact"
    : "full";
}
