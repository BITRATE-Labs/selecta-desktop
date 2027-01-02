import {
  createContext,
  useContext,
  useMemo,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import type { Snapshot } from "./api";
import { targets as mappedTargets } from "./control-choices";
import { useLab } from "./labs";
import {
  deckPresentation,
  showsTempo,
  type Preference,
  type Presentation,
} from "./deck-presentation-rule";

import { assignedDecks, otherDecks } from "./room-decks";
import {
  getSetting,
  setSetting,
  subscribeSettings,
  useSetting,
} from "./settings-store";
const RoomView = createContext<{
  others: number;
  folded: number;
  hideMeters: boolean;
  toggle: (i: number) => void;
}>({ others: 0, folded: 0, hideMeters: false, toggle: () => {} });
export const useRoomView = () => useContext(RoomView);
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
  const preference = useSetting("room.deckView");
  const others = otherDecks(s);
  const assignment = s && assignedDecks(s);
  const small = preference === "auto" ? !!assignment : preference !== "full";
  const initial = small ? others : 0;
  const scope = [s?.room?.role, assignment?.join(","), preference].join("/");
  const [override, setOverride] = useState({ scope: "", bits: 0 });
  const folded =
    initial ^ (scope === override.scope ? override.bits & others : 0);
  const density = useMemo(
    () => ({
      others,
      folded,
      hideMeters: preference === "focus",
      toggle: (i: number) =>
        setOverride((x) => ({
          scope,
          bits: (x.scope === scope ? x.bits : 0) ^ (1 << i),
        })),
    }),
    [others, folded, scope, preference],
  );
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
      <RoomView.Provider value={density}>{children}</RoomView.Provider>
    </PresentationContext.Provider>
  );
}
export function useDeckPresentation(i: number) {
  return useContext(PresentationContext)?.[i];
}

export function useTempoFader(i: number, layout: boolean) {
  const preference = useSetting("deckPresentation", String(i)) as Preference;
  return useLab("deckPresentation") ? showsTempo(preference, layout) : layout;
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
