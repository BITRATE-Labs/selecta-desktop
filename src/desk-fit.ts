import { useMemo, useSyncExternalStore } from "react";
import type { Layout, Preset, View } from "./layout";
import { chosen } from "./settings-store";
import { layoutKey } from "./settings-values";

function watch(notify: () => void) {
  window.addEventListener("resize", notify);
  return () => window.removeEventListener("resize", notify);
}

// Use the usable window after DPI and text scaling. A bigger desktop buys
// more waveform detail without making controls smaller on a laptop.
function tier(scale: number) {
  const width = window.innerWidth / scale;
  const height = window.innerHeight / scale;
  if (width >= 3150 && height >= 1780) return 3;
  if (width >= 2350 && height >= 1330) return 2;
  return width >= 1780 && height >= 980 ? 1 : 0;
}
// Deck height, waveform stack, mixer width, and the least one waveform gets.
const sizes = [
  [330, 144, 390, 36],
  [388, 186, 400, 56],
  [446, 232, 420, 80],
  [554, 324, 450, 96],
] as const;
/** The library takes over. The saved sizes stay as they are. */
export const libraryFirst = { height: 266, waveHeight: 84 };

export function useDeskFit(
  saved: Layout,
  preset: Preset,
  desk: Preset,
  view: View,
  scale: number,
  expanded = false,
) {
  const band = useSyncExternalStore(
    watch,
    () => tier(scale),
    () => 0,
  );
  return useMemo(() => {
    if (expanded) return { ...saved, ...libraryFirst };
    if (!band || view === "browse" || desk === "review") return saved;
    const [height, waveHeight, mixerWidth, lane] = sizes[band];
    // Each pair beyond four needs another row. Keep the library usable and
    // respect the same upper limit as the manual deck-height control.
    const rows = saved.deckCount / 2;
    const fittedHeight = Math.min(
      band === 1 ? 590 : 750,
      (view === "mix" ? height + 106 : height) *
        (rows === 1 ? 0.7 : Math.max(1, rows / 2)),
    );
    const fit = (key: "height" | "waveHeight" | "mixerWidth", value: number) =>
      [preset, desk].some((p) => chosen(layoutKey(key, p, view)))
        ? saved[key]
        : Math.max(saved[key], value);
    return {
      ...saved,
      height: fit("height", Math.round(fittedHeight)),
      waveHeight: fit(
        "waveHeight",
        Math.max(waveHeight, lane * saved.deckCount),
      ),
      mixerWidth: fit("mixerWidth", mixerWidth),
    };
  }, [saved, band, preset, desk, view, expanded]);
}
