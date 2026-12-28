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
const sizes = [
  [330, 144, 390],
  [388, 186, 400],
  [446, 232, 420],
  [554, 324, 450],
] as const;

export function useDeskFit(
  saved: Layout,
  preset: Preset,
  view: View,
  scale: number,
) {
  const band = useSyncExternalStore(
    watch,
    () => tier(scale),
    () => 0,
  );
  return useMemo(() => {
    if (!band || view === "browse" || preset === "review") return saved;
    const [height, waveHeight, mixerWidth] = sizes[band];
    // Each pair beyond four needs another row. Keep the library usable and
    // respect the same upper limit as the manual deck-height control.
    const rows = saved.deckCount / 2;
    const fittedHeight = Math.min(
      band === 1 ? 590 : 750,
      (view === "mix" ? height + 106 : height) *
        (rows === 1 ? 0.7 : Math.max(1, rows / 2)),
    );
    const fit = (key: "height" | "waveHeight" | "mixerWidth", value: number) =>
      chosen(layoutKey(key, preset, view))
        ? saved[key]
        : Math.max(saved[key], value);
    return {
      ...saved,
      height: fit("height", Math.round(fittedHeight)),
      waveHeight: fit("waveHeight", waveHeight),
      mixerWidth: fit("mixerWidth", mixerWidth),
    };
  }, [saved, band, preset, view]);
}
