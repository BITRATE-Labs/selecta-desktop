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
    now = s.grids?.now,
    requested = s.grids?.requested?.join(" "),
    paused = s.grids?.paused;
  const analysis = useMemo(
    () =>
      queued
        ? {
            now,
            paused,
            requested: requested ? new Set(requested.split(" ")) : undefined,
          }
        : undefined,
    [queued, now, paused, requested],
  );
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
