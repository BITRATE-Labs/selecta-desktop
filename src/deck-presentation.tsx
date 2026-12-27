import {
  createContext,
  useContext,
  useMemo,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import type { Snapshot } from "./api";
import { targets as mappedTargets } from "./control-choices";
import { useLab } from "./labs";
import {
  deckPresentation,
  type Preference,
  type Presentation,
} from "./deck-presentation-rule";

import { getSetting, setSetting, subscribeSettings } from "./settings-store";
const PresentationContext = createContext<Presentation[] | undefined>(
  undefined,
);

const read = () =>
  Array.from("01234567", (i) => getSetting("deckPresentation", i)).join(" ");
function usePreferences() {
  const raw = useSyncExternalStore(subscribeSettings, read, read);
  return useMemo(() => raw.split(" ") as Preference[], [raw]);
}
export function DeckPresentationProvider({
  s,
  children,
}: {
  s?: Snapshot | null;
  children: ReactNode;
}) {
  const enabled = useLab("deckPresentation");
  const preferences = usePreferences();
  const active = enabled ? mappedTargets(s ?? undefined).join(" ") : "";
  const modes = useMemo(() => {
    if (!enabled) return undefined;
    const targets = new Set(active.split(" "));
    return preferences.map((mode, i) => deckPresentation(i, mode, targets));
  }, [active, enabled, preferences]);
  return (
    <PresentationContext.Provider value={modes}>
      {children}
    </PresentationContext.Provider>
  );
}
export function useDeckPresentation(i: number) {
  return useContext(PresentationContext)?.[i];
}

export function DeckPresentationSettings() {
  const preferences = usePreferences();
  const modes = useContext(PresentationContext);
  return (
    <>
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit,minmax(200px,1fr))",
          gap: 8,
        }}
      >
        {preferences.map((mode, i) => (
          <label
            key={i}
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 6,
            }}
          >
            Deck {i + 1}
            <select
              value={mode}
              onChange={(e) =>
                setSetting("deckPresentation", e.currentTarget.value, String(i))
              }
            >
              <option value="auto">
                Auto{mode === "auto" && modes ? " · " + modes[i] : ""}
              </option>
              <option value="full">Full</option>
              <option value="compact">Compact</option>
            </select>
          </label>
        ))}
      </div>
    </>
  );
}
