import { rules } from "../../src/settings-registry.ts";
import { accepts } from "../../src/settings-values.ts";

type Fields = Record<string, unknown>;
type History = {
  by?: Record<string, string>;
  seen?: Record<string, string>;
  touched?: string[];
  done?: string[];
  told?: { id: string; old: Fields; changed?: boolean }[];
  from?: string | null;
  shown: string;
};

// Browser grants and stream targets are never preferences. Copy only
// settings the desk knows, keeping deliberate choices and change history.
const heldSettings = new Set([
  "display.theme",
  "display.colors",
  "decks.padTabs",
  "speakers",
  "stem_cache",
  "monitor",
  "output",
]);

function allowed(key: string) {
  if (key === "last") return true;
  const name = key.split("@")[0];
  const row = rules[name];
  if (!row || row.external || row.page === "privacy") return false;
  if (row.hold && !heldSettings.has(name)) return false;
  if (
    /^(account\.|usage\.|stream\.|broadcast\.|obs\.|record\.auto$|room\.startup$)/.test(
      name,
    )
  )
    return false;
  return row.native || Object.hasOwn(row, "default");
}

function deckChoices(value: unknown) {
  if (!Array.isArray(value)) return;
  return value.map(({ sync, lock, assign, bank, page }) => ({
    sync,
    lock,
    assign,
    bank,
    page,
  }));
}

function copyValues(source: Fields) {
  const entries = Object.entries(source).filter(([key, value]) => {
    if (!allowed(key)) return false;
    if (key === "last") return Array.isArray(value);
    return rules[key]?.native || accepts(key, value);
  });
  return Object.fromEntries(
    entries.map(([key, value]) => [
      key,
      key === "last" ? deckChoices(value) : value,
    ]),
  );
}

function history(a: History) {
  return {
    from: a.from,
    shown: a.shown,
    by: Object.fromEntries(
      Object.entries(a.by ?? {}).filter(([key]) => allowed(key)),
    ),
    seen: a.seen ?? {},
    done: a.done ?? [],
    touched: (a.touched ?? []).filter(allowed),
    told: (a.told ?? []).map(({ id, old, changed }) => ({
      id,
      old: copyValues(old),
      changed,
    })),
  };
}

export function copySettings(value: unknown) {
  if (!(value instanceof Uint8Array))
    throw Error("Finish saving settings before duplicating this profile.");
  const data = JSON.parse(new TextDecoder().decode(value));
  if (!data?.about || typeof data.about.shown !== "string")
    throw Error("Could not read the saved profile settings.");
  return new TextEncoder().encode(
    JSON.stringify({ ...copyValues(data), about: history(data.about) }),
  );
}
