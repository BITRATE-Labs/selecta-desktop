// Every setting, settings link and tool by stable key. Data only, so node
// tests import it. The agent API reads the same JSON: its keys, labels and
// sections are these (src-tauri/src/desk/agent/settings.rs). A key an agent
// can use never changes. The same rows also supply the defaults.
import { descriptions } from "./setting-language.ts";
import registry from "./settings-registry.json" with { type: "json" };

export const sections = [
  ["general", "General", "settings"],
  ["decks", "Decks", "mix"],
  ["audio", "Audio", "speaker"],
  ["controller", "Controller", "midi"],
  ["library", "Library", "library"],
  ["recording", "Recording", "rec"],
  ["rooms", "Rooms", "room"],
  ["privacy", "Privacy", "shield"],
  ["advanced", "Advanced", "flask"],
] as const;
export type Section = (typeof sections)[number][0];
/** A dialog or panel a row opens instead of holding a control. */
export type Panel =
  | "text"
  | "layout"
  | "jumps"
  | "master"
  | "audio"
  | "midi"
  | "mapping"
  | "music"
  | "linked-libraries"
  | "vrdex"
  | "selecta"
  | "usage"
  | "beatport"
  | "headset"
  | "welcome"
  | "setup"
  | "diagnostics"
  | "shortcuts"
  | "voice";
export type Setting = {
  key: string;
  label: string;
  /** Extra search terms, not shown. */
  words?: string;
  /** Where it is shown. Never "advanced": `advanced` moves it there. */
  section: Exclude<Section, "advanced">;
  advanced?: boolean;
  open?: Panel;
  /** Hidden in the browser build. */
  desktop?: boolean;
  /** Shown only while this desktop feature is on. */
  flag?: string;
  /** Shown only to a member with the assistant. */
  invited?: boolean;
};
export type SettingKey = keyof typeof registry;
export type Descriptor = {
  label: string;
  section?: string;
  page?: string;
  per?: string;
  at?: Record<string, unknown>;
  default?: unknown;
  min?: number;
  max?: number;
  values?: readonly unknown[];
  hex?: boolean;
  fields?: readonly string[];
  native?: boolean;
  hold?: boolean;
  usage?: boolean;
  external?: boolean;
  testing?: boolean;
  browser?: boolean;
  pane?: string;
  field?: string;
};
export const rules: Readonly<Record<string, Descriptor>> = registry;
export const rows = Object.entries(registry).map(([key, item]) => ({
  key,
  ...item,
}));
export const settings = rows.filter(
  (row) => "section" in row && !("pane" in row),
) as readonly Setting[];

const split = (text: string) => text.toLowerCase().split(/[^a-z0-9:]+/);
/** Every word typed starts a word of the label, search words or section. */
export function search<T extends Setting>(query: string, rows: readonly T[]) {
  const typed = split(query).filter(Boolean);
  if (!typed.length) return [];
  const name = Object.fromEntries(sections.map(([key, label]) => [key, label]));
  const matches = rows.filter((row) => {
    const words = split([row.label, row.words, name[row.section]].join(" "));
    return typed.every((t) => words.some((w) => w.startsWith(t)));
  });
  return matches.length ? matches : descriptions(query, rows);
}
