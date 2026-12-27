import { useMemo, type ReactNode } from "react";
import type { Side, Snapshot } from "./api";
import { VisibleSides } from "./deck-count";
import { DeckPresentationProvider } from "./deck-presentation";
import { DisplayPreset, type Preset } from "./layout";
import { Analysis } from "./waiting-tempo";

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
  const queued = !!s.grids,
    now = s.grids?.now;
  const analysis = useMemo(() => (queued ? { now } : undefined), [queued, now]);
  return (
    <DisplayPreset.Provider value={preset}>
      <VisibleSides.Provider value={shown}>
        <Analysis.Provider value={analysis}>
          <DeckPresentationProvider s={s}>{children}</DeckPresentationProvider>
        </Analysis.Provider>
      </VisibleSides.Provider>
    </DisplayPreset.Provider>
  );
}
