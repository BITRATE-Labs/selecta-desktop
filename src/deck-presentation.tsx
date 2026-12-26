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
  readPresentation,
  type Presentation,
} from "./deck-presentation-rule";

const key = "selecta.deckPresentation";
const changed = "selecta-deck-presentation-changed";
const PresentationContext = createContext<Presentation[] | undefined>(
  undefined,
);

function subscribe(update: () => void) {
  window.addEventListener(changed, update);
  window.addEventListener("storage", update);
  return () => {
    window.removeEventListener(changed, update);
    window.removeEventListener("storage", update);
  };
}
function read() {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function usePreferences() {
  const raw = useSyncExternalStore(subscribe, read);
  return useMemo(() => readPresentation(raw), [raw]);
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
  const [error, warn] = useState(false);
  return (
    <>
      <p>
        Auto uses compact controls when the fader, trim, EQ and tempo are all
        mapped.
      </p>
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
              onChange={(e) => {
                const next = [...preferences];
                const value = e.currentTarget.value;
                next[i] =
                  value === "full" || value === "compact" ? value : "auto";
                try {
                  localStorage.setItem(key, JSON.stringify(next));
                  window.dispatchEvent(new Event(changed));
                  warn(false);
                } catch {
                  warn(true);
                }
              }}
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
      {error && <p role="alert">Couldn’t save deck controls on this device.</p>}
    </>
  );
}
