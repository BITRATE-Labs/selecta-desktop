import { useLayoutEffect, useSyncExternalStore, useMemo } from "react";
import { colorValue, swatchInk, contrast } from "./color-value";
import {
  defaultColors,
  resolveTheme,
  type Palettes,
  palette,
  readable,
} from "./desk-palette";
import {
  deckColor,
  encodeScheme,
  letters,
  vocalHues,
  type Scheme,
} from "./room-colors";
import type { Layout } from "./layout";
import { getSetting, useSetting } from "./settings-store";

// Keep the local layout separate from the paint on screen. A room can never
// pass its colors on through another desk's settings or its next room.
let local: Layout | undefined;
export function useLocalPalette(layout: Layout) {
  useLayoutEffect(() => {
    local = layout;
  }, [layout]);
}
export function myScheme(): Scheme {
  if (!local) throw Error("Open the decks to offer your theme.");
  const page = local;
  const tone = resolveTheme(getSetting("display.theme"), read());
  const colors: Palettes = getSetting("display.colors");
  return {
    tone,
    colors: colors[tone] && { ...defaultColors[tone], ...colors[tone] },
    decks: letters.map((_, i) => deckColor(page, i)),
    vocal: colorValue(page.vocalColor, vocalHues),
  };
}
export const myRoomTheme = () => encodeScheme(myScheme());

const listeners = new Set<() => void>();
let chosen: Scheme | undefined;
// null explicitly previews the local theme. undefined ends the preview.
let preview: Scheme | null | undefined;
const current = () => (preview === undefined ? chosen : (preview ?? undefined));
function subscribe(update: () => void) {
  listeners.add(update);
  return () => {
    listeners.delete(update);
  };
}
const notify = () => listeners.forEach((w) => w());
export function previewTheme(scheme?: Scheme | null) {
  preview = scheme;
  notify();
}
export function chooseTheme(scheme?: Scheme) {
  chosen = scheme;
  preview = undefined;
  notify();
}
export function useRoomPalette() {
  return useSyncExternalStore(subscribe, current, current);
}

const media = globalThis.matchMedia?.("(prefers-color-scheme: light)");
function watchTone(change: () => void) {
  media?.addEventListener("change", change);
  return () => media?.removeEventListener("change", change);
}
const read = () => media?.matches ?? false;
export function useTone() {
  const light = useSyncExternalStore(watchTone, read, read);
  return resolveTheme(useSetting("display.theme"), light);
}

export function useDeskScheme() {
  const personal = useTone();
  const room = useRoomPalette();
  const tone = room?.tone ?? personal;
  const colors: Palettes = useSetting("display.colors");
  const chosen = room ? room.colors : colors[tone];
  return { tone, chosen, room };
}

// Preserve the selected color for the edge, the fader and the waveform.
// Labels have separate contrast targets for the desk, badge and dark lane.
export function useDeckInks(layout: Layout) {
  const { tone, chosen, room } = useDeskScheme();
  return useMemo(() => {
    const { field } = palette({ ...defaultColors[tone], ...chosen });
    const vars: Record<string, string> = {
      "--vocal-color": room?.vocal ?? colorValue(layout.vocalColor, vocalHues),
    };
    for (const [i, l] of letters.entries()) {
      const hex = room?.decks[i] ?? deckColor(layout, i);
      const key = "--" + l.toLowerCase();
      vars[key] = hex;
      vars[key + "-label"] = readable(hex, field, 5.3);
      vars[key + "-wave"] = readable(hex, "#0c1119", 5);
      vars[key + "-ink"] =
        contrast(hex, "#0b1019") >= 4.5 ? "#0b1019" : swatchInk(hex);
    }
    return vars;
  }, [tone, chosen, room, layout]);
}
