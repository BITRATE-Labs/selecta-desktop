import type { ReactNode } from "react";
import type { Side, Snapshot } from "./api";
import { VisibleSides } from "./deck-count";
import { DeckPresentationProvider } from "./deck-presentation";
import { DisplayPreset, type Preset } from "./layout";

export function DeskProviders({
  s,
  preset,
  shown,
  children,
}: {
  s: Snapshot;
  preset: Preset;
  shown: Side[];
  children: ReactNode;
}) {
  return (
    <DisplayPreset.Provider value={preset}>
      <VisibleSides.Provider value={shown}>
        <DeckPresentationProvider s={s}>{children}</DeckPresentationProvider>
      </VisibleSides.Provider>
    </DisplayPreset.Provider>
  );
}
