// One cache for the window. The desk owns the file, the change list and
// controller settings. Importing this module never starts a desk or a request.
import { takeEarly } from "./early.ts";
import { localStorage } from "./window-storage.ts";
import { useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";
import changes from "./settings-changes.json" with { type: "json" };
import { rules } from "./settings-registry.ts";
import {
  accepts,
  defaultValue,
  firstReading,
  same,
  settingKeys,
  validScope,
  type SettingValue,
  type Values,
  type WindowKey,
} from "./settings-values.ts";

type Notice = { id: string; old: Values; changed?: boolean };
export type History = {
  from: string | null;
  shown: string;
  done?: string[];
  told: Notice[];
  by: Record<string, string>;
  seen: Record<string, string>;
  touched: string[];
};
type Snapshot = {
  values: Values;
  defaults: Values;
  about: History | null;
  version: string;
};
type Operation = {
  master?: "keep" | "use";
  set?: Values;
  app?: boolean;
  clear?: string[];
  seen?: string;
  touch?: string;
  shown?: boolean;
  first?: Values;
  retained?: Values;
  from?: string | null;
};
type Request = (op: Operation) => Promise<Snapshot>;
const empty: History = {
  from: null,
  shown: "",
  told: [],
  by: {},
  seen: {},
  touched: [],
};
const offline: Snapshot = {
  values: {},
  defaults: {},
  about: empty,
  version: "",
};
let current = offline;
let confirmed = offline;
let request: Request | undefined;
let testing = false;
const desktop =
  typeof window === "undefined" || "__TAURI_INTERNALS__" in window;
const listeners = new Set<() => void>();
export function subscribeSettings(fn: () => void) {
  listeners.add(fn);
  return () => void listeners.delete(fn);
}
function publish(next: Snapshot) {
  // Keep references for unchanged object values. UseSyncExternalStore can
  // then ignore writes to other controls, even while dragging a fader.
  for (const [key, value] of Object.entries(next.values))
    if (typeof value === "object" && same(current.values[key], value))
      next.values[key] = current.values[key];
  if (same(next.about, current.about)) next.about = current.about;
  current = next;
  listeners.forEach((fn) => fn());
}
const send = <T>(cmd: string, values: Values = {}) =>
  invoke<T>("request", { req: { cmd, ...values } });
function report(error: unknown) {
  if (typeof window !== "undefined")
    window.dispatchEvent(
      new CustomEvent("notice", {
        detail: "Could not save settings. " + String(error),
      }),
    );
}
// Removed control heatmap. Never delete rollback preferences.
function removeOldHeatmap() {
  try {
    for (const key of localStorage.keys())
      if (key.startsWith("selecta.localHeat.")) localStorage.removeItem(key);
  } catch {
    // Read-only storage can still supply a first reading.
  }
}

/** Called once before first render. Nothing writes to the 0.8.0 stores. */
export async function openSettings(
  query: Request = (op) => send<Snapshot>("settings", op),
  legacy?: Pick<Storage, "getItem">,
) {
  const snapshot = await (takeEarly<Snapshot>("settings") ?? query({}));
  const hasDesk = !!snapshot?.defaults;
  let next = snapshot;
  if (!snapshot?.about) {
    const first = firstReading(legacy ?? localStorage, desktop, testing);
    if (hasDesk) {
      next = await query(first);
      if (!legacy) removeOldHeatmap();
    } else {
      // A standalone view has no desk. Keep choices in memory only.
      next = { ...offline, values: { ...first.first, ...first.retained } };
    }
  }
  if (next?.about) {
    request = hasDesk ? query : undefined;
    confirmed = next;
    publish(next);
  }
}
export function testingDefaults(on: boolean) {
  if (testing !== on) {
    testing = on;
    publish({ ...current });
  }
}

// Review looks like the desk. Only a choice made in review differs.
let desk = "keyboard";
export function followDesk(preset: string) {
  if (desk === preset) return;
  desk = preset;
  publish({ ...current });
}
const onDesk = (key: string) => key.replace(/@review(?=\.|$)/, "@" + desk);
export function defaultFor(key: string): unknown {
  const own = onDesk(key);
  if (own !== key) return getSetting(own);
  return current.defaults[key] ?? defaultValue(key, desktop, testing);
}
export function getSetting<K extends WindowKey>(
  name: K,
  scope?: string,
): SettingValue<K>;
export function getSetting(name: string, scope?: string): unknown;
export function getSetting(name: string, scope?: string) {
  const key = scope === undefined ? name : name + "@" + scope;
  const value = current.values[key];
  return value !== undefined &&
    (Object.hasOwn(current.defaults, key) || accepts(key, value))
    ? value
    : defaultFor(key);
}
export function useSetting<K extends WindowKey>(
  name: K,
  scope?: string,
): SettingValue<K> {
  const read = () => getSetting(name, scope);
  return useSyncExternalStore(subscribeSettings, read, read);
}
export function useNativeSetting(name: string) {
  const read = () => getSetting(name);
  return useSyncExternalStore(subscribeSettings, read, read);
}
export function chosen(key: string) {
  return Object.hasOwn(current.values, key) && !current.about?.by[key];
}
export function getChosenSettingNames(): string[] {
  const names = new Set<string>();
  for (const key of Object.keys(current.values)) {
    const [name] = key.split("@");
    const row = rules[name];
    if (
      row?.usage &&
      !row.hold &&
      !row.external &&
      validScope(key) &&
      chosen(key)
    )
      names.add(name);
  }
  return [...names].sort();
}
export const readHistory = () => current.about ?? empty;
export function useSettingsHistory() {
  return useSyncExternalStore(subscribeSettings, readHistory, readHistory);
}
export const savedKeys = () => Object.keys(current.values);
export function useSavedKeys(prefix = "") {
  const keys = () =>
    savedKeys()
      .filter((k) => k.startsWith(prefix))
      .join(" ");
  return useSyncExternalStore(subscribeSettings, keys, keys)
    .split(" ")
    .filter(Boolean);
}
function preview(source: Snapshot, op: Operation): Snapshot {
  if (!op.set && !op.clear) return source;
  const values = { ...source.values },
    about = { ...(source.about ?? empty) },
    by = { ...about.by };
  for (const key of op.clear ?? []) {
    delete values[key];
    delete by[key];
  }
  for (const [key, value] of Object.entries(op.set ?? {})) {
    if (op.app) {
      if (!Object.hasOwn(values, key) || by[key]) by[key] = "app";
    } else delete by[key];
    values[key] = value;
  }
  return { ...source, values, about: { ...about, by } };
}
// Only one command is in flight. Unsent moves can coalesce, but a user
// decision, a reset and an automatic change must retain their order.
type Write = {
  op: Operation;
  ok: () => void;
  fail: (e: unknown) => void;
  result: Promise<void>;
};
const queue: Write[] = [];
let running = false;
async function drain() {
  if (running || !request) return;
  running = true;
  try {
    while (queue.length) {
      const job = queue[0];
      try {
        confirmed = await request(job.op);
        job.ok();
      } catch (e) {
        job.fail(e);
      } finally {
        queue.shift();
        publish(queue.reduce((s, { op }) => preview(s, op), confirmed));
      }
    }
  } finally {
    running = false;
  }
}
function write(op: Operation) {
  if (!request) {
    confirmed = preview(confirmed, op);
    publish(confirmed);
    return Promise.resolve();
  }
  const tail = queue.length > 1 ? queue.at(-1) : undefined;
  if (tail?.op.set && op.set && tail.op.app === op.app) {
    Object.assign(tail.op.set, op.set);
    publish(preview(current, op));
    return tail.result;
  }
  const job = {} as Write;
  job.op = op;
  job.result = new Promise<void>((ok, fail) => {
    job.ok = ok;
    job.fail = fail;
  });
  queue.push(job);
  if (op.set || op.clear) publish(preview(current, op));
  void drain();
  return job.result;
}
export const settingsSaved = () => queue.at(-1)?.result ?? Promise.resolve();
export const refreshSettings = () => (request ? write({}) : Promise.resolve());
export function seen(page: string) {
  if (request && readHistory().seen[page] !== current.version)
    void write({ seen: page }).catch(report);
}
export function touchSetting(key: string) {
  if (request && rules[key]?.external && !readHistory().touched.includes(key))
    void write({ touch: key }).catch(report);
}
export function markNotesShown() {
  return write({ shown: true });
}
export function chooseMasterSettings(master: "keep" | "use") {
  return write({ master });
}
export function setSettings(values: Values, app = false) {
  const set = Object.fromEntries(
    Object.entries(values).filter(
      ([key, v]) => accepts(key, v) && !same(getSetting(key), v),
    ),
  );
  if (!Object.keys(set).length) return;
  void write({ set, app }).catch(report);
}
export function setSetting(
  name: WindowKey,
  value: unknown,
  scope?: string,
  app = false,
) {
  setSettings(
    { [scope === undefined ? name : name + "@" + scope]: value },
    app,
  );
}
/** Use the very same commands and checks as the controls, including when
 * restoring several defaults together. Clearing never bypasses a guard. */
async function applyNative(values: Values) {
  const pickup: Values = {};
  for (const [key, value] of Object.entries(values)) {
    if (!rules[key]?.native) continue;
    if (key.startsWith("pickup.")) pickup[key.slice(7)] = value;
    else if (key.startsWith("midi."))
      await send("midi_options", { settings: { [key.slice(5)]: value } });
    else
      await send("deck_setting", {
        setting: key,
        ...(typeof value === "boolean" ? { on: value } : { value }),
      });
  }
  if (Object.keys(pickup).length) {
    const { pickup: now } = await send<{ pickup?: Values }>("midi");
    await send("midi_pickup", {
      mode: "instant",
      overrides: {},
      ...now,
      ...pickup,
    });
  }
}
export function canReset(key: string) {
  const row = rules[key.split("@")[0]];
  return (
    !!row &&
    !row.hold &&
    !row.external &&
    validScope(key) &&
    (row.native
      ? Object.hasOwn(current.defaults, key)
      : Object.hasOwn(row, "default"))
  );
}
export async function resetSettings(keys: string[]) {
  await settingsSaved();
  const clear = [
    ...new Set(
      keys.filter((k) => canReset(k) && Object.hasOwn(current.values, k)),
    ),
  ];
  if (!clear.length) return;
  const values = Object.fromEntries(clear.map((k) => [k, defaultFor(k)]));
  try {
    await applyNative(values);
    await write({ clear });
  } catch (e) {
    await refreshSettings().catch(() => {});
    throw e;
  }
}
function undoValues(id: string) {
  const told = readHistory().told.find((t) => t.id === id);
  const row = changes.find((r) => r.id === id);
  if (!row || !told || told.changed) return;
  const values: Values = {};
  for (const key of settingKeys(row.key)) {
    if (!canReset(key) || chosen(key)) continue;
    const value = Object.hasOwn(told.old, key)
      ? told.old[key]
      : onDesk(key) === key
        ? row.was
        : undefined;
    if (value !== undefined && !same(value, getSetting(key)))
      values[key] = value;
  }
  return Object.keys(values).length ? values : undefined;
}
export const canUndoSettingsChange = (id: string) => !!undoValues(id);
export async function undoSettingsChange(id: string) {
  await settingsSaved();
  const values = undoValues(id);
  if (!values) return;
  await applyNative(values);
  const set = Object.fromEntries(
    Object.entries(values).filter(([k]) => accepts(k, values[k])),
  );
  await write(Object.keys(set).length ? { set } : {});
}
