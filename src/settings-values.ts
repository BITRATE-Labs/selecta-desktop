// Data only. The window can recover one old preference without importing
// controls, starting audio or writing anything back to the old stores.
import changes from "./settings-changes.json" with { type: "json" };
import { validShortcut } from "./keyboard-bindings.ts";
import { readPreset } from "./startup-policy.ts";
import { validSlots } from "./deck-order.ts";
import { midiModels } from "./midi-models.ts";
import { rules } from "./settings-registry.ts";
import { isPadTabs } from "./pad-banks.ts";
import { isHex } from "./color-value.ts";
import { validColors } from "./desk-palette.ts";
import type registry from "./settings-registry.json";

export type Values = Record<string, unknown>;
export type Defaults = typeof registry;
export type WindowKey = {
  [K in keyof Defaults]: Defaults[K] extends { default: unknown } ? K : never;
}[keyof Defaults];
export type SettingValue<K extends WindowKey> = Defaults[K] extends {
  default: infer T;
}
  ? T
  : never;
export const presets = [
  "keyboard",
  "controller",
  "practice",
  "review",
] as const;
export const views = ["stack", "mix", "browse"] as const;
const scopes: Record<string, readonly string[]> = {
  preset: presets,
  page: presets.flatMap((p) => views.map((v) => p + "." + v)),
  pane: ["0", "1", "2", "3"],
  deck: [..."01234567"],
  venue: ["simple", "orbit"],
  model: midiModels,
};
export const validScope = (key: string) => {
  const [name, at, extra] = key.split("@");
  const per = rules[name]?.per;
  return (
    extra === undefined && (per ? scopes[per]?.includes(at) : at === undefined)
  );
};
export function settingKeys(name: string) {
  const per = rules[name]?.per;
  return per ? scopes[per].map((at) => name + "@" + at) : [name];
}
export function defaultValue(
  key: string,
  desktop = true,
  testing = false,
): unknown {
  const [name, page = ""] = key.split("@");
  const row = rules[name];
  if (!row) return;
  if (!desktop && row.browser !== undefined) return row.browser;
  if (row.testing && desktop) return testing;
  const [preset, view] = page.split(".");
  return row.at?.[page] ?? row.at?.[preset] ?? row.at?.[view] ?? row.default;
}

export const same = (a: unknown, b: unknown): boolean => {
  if (a === b) return true;
  if (
    !a ||
    !b ||
    typeof a !== "object" ||
    typeof b !== "object" ||
    Array.isArray(a) !== Array.isArray(b)
  )
    return false;
  return (
    Object.keys(a).length === Object.keys(b).length &&
    Object.entries(a).every(
      ([key, v]) => Object.hasOwn(b, key) && same(v, (b as Values)[key]),
    )
  );
};
const object = (v: unknown): Values =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Values) : {};
const columns = new Set<string>(rules["browse.columns"].fields);
function readColumns(raw: Values) {
  if (!Array.isArray(raw.fields)) return;
  return {
    fields: [
      ...new Set(
        raw.fields.filter((v) => typeof v === "string" && columns.has(v)),
      ),
    ],
    numbers: raw.numbers !== false,
  };
}

function validPickupMap(value: unknown) {
  return (
    !!value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.entries(value).every(
      ([k, v]) =>
        /^(?:[a-h]|mix)\.[a-z]+$/.test(k) &&
        ["assist", "manual", "hardware"].includes(v),
    )
  );
}

function validPaneWidth(value: unknown) {
  return (
    typeof value === "string" &&
    /^\d+(?:\.\d+)?$/.test(value) &&
    Number(value) >= 0 &&
    Number(value) <= 100
  );
}

function validScalar(name: string, value: unknown) {
  const row = rules[name];
  if (typeof row.default !== typeof value) return false;
  if (row.hex && isHex(value)) return true;
  if (row.values) return row.values.includes(value);
  if (typeof value !== "number") return true;
  if (name === "display.textSize" && value === 0) return true;
  if (
    (name === "headset.pair" || name === "record.minimumBars") &&
    !Number.isInteger(value)
  )
    return false;
  return (
    Number.isFinite(value) &&
    value >= (row.min ?? -Infinity) &&
    value <= (row.max ?? Infinity)
  );
}

function validOrder(name: string, value: unknown) {
  if (name === "view.deckSlots") return validSlots(value);
  if (name === "view.channelSlots" || name === "view.waveSlots")
    return value === "auto" || validSlots(value);
}

/** Validate before reading or sending. One damaged setting can't ruin its neighbours. */
export function accepts(key: string, value: unknown): boolean {
  const [name] = key.split("@");
  const row = rules[name];
  if (!row || !Object.hasOwn(row, "default") || !validScope(key)) return false;
  if (name === "room.startup") return same(readPreset(value), value);
  if (name === "voice.key" || name.startsWith("shortcut."))
    return validShortcut(name, value);
  if (name === "decks.padTabs") return isPadTabs(value);
  if (name === "display.colors") return validColors(value);
  if (name === "controller.custom") return validPickupMap(value);
  if (name === "browse.columns")
    return same(readColumns(object(value)), value) && value !== undefined;
  if (name === "browse.pct") return validPaneWidth(value);
  return validOrder(name, value) ?? validScalar(name, value);
}

export const choiceKeys = {
  policy: "controller.policy",
  custom: "controller.custom",
  ghosts: "controller.ghosts",
  selectNext: "controller.selectNext",
  mute: "load.muted",
  live: "load.mode",
  firstAtZero: "load.firstAtZero",
  leadIn: "load.leadIn",
  assisted: "load.assisted",
  start: "load.start",
} as const;
export const layoutBook = "selecta-desktop.desk.2";
export const layoutPreset = layoutBook + ".preset";
export const libraryBook = "selecta-desktop.browser.2";
export const bookKey = (preset: string) =>
  preset === "keyboard" ? layoutBook : layoutBook + "." + preset;
export const layoutKey = (key: string, preset: string, view: string) => {
  const name = "view." + key;
  return (
    name +
    (rules[name]?.per === "page"
      ? "@" + preset + "." + view
      : rules[name]?.per === "preset"
        ? "@" + preset
        : "")
  );
};

type Legacy = {
  raw: (key: string) => string | null;
  parse: (key: string) => unknown;
  put: (key: string, value: unknown, explicit?: boolean) => void;
};

function readBook(book: Values, p: string, last: string, put: Legacy["put"]) {
  const active =
    views.find((v) => v === book.mode) ?? (p === "practice" ? "mix" : "stack");
  for (const view of views) {
    const values = object(object(book.pages)[view]);
    for (const [k, v] of Object.entries(values)) {
      const row = rules["view." + k];
      if (
        !row ||
        (!row.per && (p !== last || view !== active)) ||
        (row.per === "preset" && view !== active)
      )
        continue;
      put(layoutKey(k, p, view), v);
    }
  }
}

function readLayouts({ raw, parse, put }: Legacy) {
  const selected = raw(layoutPreset);
  const last = presets.find((p) => p === selected) ?? "keyboard";
  const books = presets.map((p) => object(parse(bookKey(p))));
  const pages = books.flatMap((b) =>
    views.map((v) => object(object(b.pages)[v])),
  );
  const bandsOff =
    pages.some((p) => p.frequency === false) &&
    pages.every((p) => p.waveColor === undefined);
  for (const [i, p] of presets.entries()) readBook(books[i], p, last, put);
  if (bandsOff) put("view.waveColor", "deck");
  return selected;
}

function readControls({ raw, parse, put }: Legacy) {
  const controls = object(parse("selecta-control-choices-v1"));
  const live = raw("selecta-live-load");
  if (live === "1" || live === "0") controls.live = live === "1";
  for (const [k, name] of Object.entries(choiceKeys)) put(name, controls[k]);
  for (const [prefix, key] of [
    ["voice", "selecta-voice"],
    ["room", "selecta-room-defaults"],
    ["headset", "selecta.monitor.v1"],
  ]) {
    for (const [k, v] of Object.entries(object(parse(key))))
      put(prefix + "." + k, v);
  }
  const launch = readPreset(parse("selecta-startup-room-v1"));
  if (launch) put("room.startup", launch, true);
}

function readLibrary({ parse, put }: Legacy, retained: Values) {
  const library = object(parse(libraryBook));
  put("browse.split", library.mode);
  if (Array.isArray(library.panes))
    for (const [i, rawPane] of library.panes.slice(0, 4).entries()) {
      const p = object(rawPane);
      put("browse.pct@" + i, p.pct);
      put("browse.sideHidden@" + i, p.sideHidden);
      const old = readColumns(p);
      if (old) put("browse.columns@" + i, old);
      const current = readColumns(object(p.columns));
      if (current) retained["browse.columns@" + i] = current;
    }
}

function readDevicesAndLabs({ raw, parse, put }: Legacy) {
  for (const model of scopes.model)
    put("asio.connect@" + model, raw("selecta.asio.connect.v1." + model), true);
  const presentation = parse("selecta.deckPresentation");
  if (Array.isArray(presentation))
    presentation.slice(0, 8).forEach((v, i) => put("deckPresentation@" + i, v));
  for (const venue of scopes.venue)
    for (const field of ["width", "fps"]) {
      const value = raw("selecta-obs-video-" + venue + "-" + field);
      if (value !== null) put("obs." + field + "@" + venue, Number(value));
    }
  for (const key of Object.keys(rules))
    if (key.startsWith("labs.")) {
      const value = raw("selecta." + key);
      if (value === "true" || value === "false")
        put(key, value === "true", true);
    }
}

function readScalars({ raw, put }: Legacy) {
  const scalar = (
    name: string,
    key: string,
    read: (v: string) => unknown = (v) => v,
  ) => {
    const value = raw(key);
    if (value !== null) put(name, read(value), true);
  };
  const toggle = (on: string, off: string) => (value: string) =>
    value === on ? true : value === off ? false : undefined;
  scalar("display.textSize", "selecta.text.v1", (v) =>
    v.trim() ? Number(v) : undefined,
  );
  scalar("library.duplicates", "selecta-desktop.playlist-duplicates");
  scalar(
    "library.missing",
    "selecta-desktop.missing-tracks",
    toggle("true", "false"),
  );
  scalar("beatport.quality", "bpQuality");
  scalar("record.auto", "selecta-desktop.auto-record", toggle("1", "0"));
  scalar("record.performance", "selecta-desktop.performance", toggle("1", "0"));
  scalar("record.format", "selecta-desktop.recording-format");
  scalar("room.shareCursor", "selecta.roomPointers", toggle("on", "off"));
  scalar("room.showCursors", "selecta.roomPointers", toggle("on", "off"));
  scalar("room.hideReactions", "selecta-hide-reactions", toggle("1", ""));
  scalar(
    "vrdex.pictures",
    "selecta.vrdex.pictures.v1",
    toggle("true", "false"),
  );
  scalar("visuals.previewRate", "selecta-preview-fps", Number);
  scalar("visuals.snap", "selecta-visual-snap", toggle("on", "off"));
  scalar("visuals.dock", "selecta-program-dock");
}

/** Read 0.8.0 once. Values kept by earlier previews after the column reset
 * are already deliberate choices. Preserve them after running the change list. */
export function firstReading(
  store: Pick<Storage, "getItem">,
  desktop = true,
  testing = false,
) {
  const raw = (key: string) => store.getItem(key);
  const parse = (key: string): unknown => {
    const s = raw(key);
    if (!s) return;
    try {
      return JSON.parse(s);
    } catch {
      return undefined;
    }
  };
  const first: Values = {},
    retained: Values = {};
  const put = (key: string, value: unknown, explicit = false) => {
    if (!accepts(key, value)) return;
    const was = changes.find(
      (r) => r.key === key || key.startsWith(r.key + "@"),
    )?.was;
    if (
      explicit ||
      !same(
        value,
        was === undefined ? defaultValue(key, desktop, testing) : was,
      )
    )
      first[key] = value;
  };
  const legacy = { raw, parse, put };
  const selected = readLayouts(legacy);
  readControls(legacy);
  readLibrary(legacy, retained);
  readDevicesAndLabs(legacy);
  readScalars(legacy);
  return { first, retained, from: selected ? "0.8.0" : null };
}
