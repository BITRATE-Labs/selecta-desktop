// Pure assignment rules shared by the desk, voice, settings, menu and help.
import registry from "./settings-registry.json" with { type: "json" };
import voiceKeys from "./voice-keys.json" with { type: "json" };

type InRegistry<K> = K extends `shortcut.${infer Id}` ? Id : never;
export type CommandId = InRegistry<keyof typeof registry> | "talk";
export type Activation = "hold" | "toggle";
export type Binding = {
  id: CommandId;
  setting: string;
  label: string;
  key: string;
  original: string;
  group: ReturnType<typeof section>;
  style?: Activation;
  styleSetting?: string;
};
import extra from "./shortcut-keys.json" with { type: "json" };
const names: Record<string, string> = extra.names;
const codes = new Set(Object.keys(names));
const simple = /^(?:Key[A-Z]|Digit[0-9])$/;
const modifiers = /^(?:Ctrl\+)?(?:Alt\+)?(?:Shift\+)?([A-Za-z0-9]+)$/;
export const backgroundKey = (code: string) => Object.hasOwn(voiceKeys, code);
const paired = (id: string) => id.startsWith("deck");
export function validShortcut(
  setting: string,
  value: unknown,
): value is string {
  if (typeof value !== "string") return false;
  if (!value) return true;
  const code = modifiers.exec(value)?.[1];
  if (!code || extra.reserved.includes(value)) return false;
  if (setting.startsWith("shortcut.deck") && code !== value) return false;
  if (
    code.startsWith("Mouse") &&
    setting !== "voice.key" &&
    setting !== "shortcut.audience"
  )
    return false;
  return simple.test(code) || codes.has(code) || backgroundKey(code);
}

type Stroke = {
  key?: string;
  code?: string;
  button?: number;
  buttons?: number;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  isComposing?: boolean;
  getModifierState?: (key: string) => boolean;
};
export function baseCode(e: Stroke) {
  // Some embedded views report an auxiliary press as middle while the
  // depressed button mask still identifies a single side button.
  if (e.button === 1 && (e.buttons === 8 || e.buttons === 16))
    return e.buttons === 8 ? "Mouse3" : "Mouse4";
  if (e.button != null) return "Mouse" + e.button;
  const key = e.key ?? "";
  if (/^[A-Za-z]$/.test(key)) return "Key" + key.toUpperCase();
  if (/^\d$/.test(key)) return "Digit" + key;
  return Object.keys(names).find((c) => names[c] === key) ?? (e.code || key);
}

export function combo(e: Stroke) {
  if (
    e.isComposing ||
    e.getModifierState?.("AltGraph") ||
    (e.metaKey && e.ctrlKey)
  )
    return "";
  const key = e.key === "?" ? "Slash" : baseCode(e);
  return (
    (e.ctrlKey || e.metaKey ? "Ctrl+" : "") +
    (e.altKey ? "Alt+" : "") +
    (e.shiftKey || e.key === "?" ? "Shift+" : "") +
    key
  );
}
/** Releasing any part ends the original hold, even if focus or the layer changed. */
export function heldKey(key: string, e: Stroke) {
  const code = e.button == null ? baseCode(e) : "Mouse" + e.button;
  if (e.button === 1 && e.buttons === 0 && /(?:^|\+)Mouse[34]$/.test(key))
    return true;
  if (e.key === "?" && key.endsWith("Slash")) return true;
  if (/^(?:Control|Meta)(Left|Right)?$/.test(code))
    return key.startsWith("Ctrl+");
  if (/^Alt(Left|Right)?$/.test(code)) return key.includes("Alt+");
  if (/^Shift(Left|Right)?$/.test(code)) return key.includes("Shift+");
  return key.split("+").at(-1) === code;
}
export function display(key: string, mac = false) {
  if (!key) return "";
  if (key === "Shift+Slash") return "?";
  const parts = key.split("+");
  const base = parts.pop()!;
  const name = backgroundKey(base)
    ? voiceKeys[base as keyof typeof voiceKeys][0]
    : (names[base] ?? base.replace(/^(?:Digit|Key)/, ""));
  return [...parts, String(name)]
    .join("+")
    .replace(/^Ctrl\+/, mac ? "Cmd+" : "Ctrl+");
}
function section(id: string) {
  if (id === "talk" || id === "audience") return "Voice";
  if (paired(id) || id === "selectLeft" || id === "selectRight") return "Decks";
  if (
    id.startsWith("load") ||
    id.startsWith("pane") ||
    ["findTrack", "previousTrack", "nextTrack"].includes(id)
  )
    return "Library";
  if (["crossLeft", "crossRight", "bass"].includes(id)) return "Mixer";
  return "Application";
}
const styleSettings: Partial<
  Record<CommandId, "voice.style" | "mic.activation">
> = { talk: "voice.style", audience: "mic.activation" };
const commands = Object.keys(registry).filter(
  (k) => k.startsWith("shortcut.") || k === "voice.key",
) as (keyof typeof registry)[];
type Read = (setting: string) => unknown;
function binding(setting: keyof typeof registry, read: Read): Binding {
  const id = (
    setting === "voice.key" ? "talk" : setting.slice("shortcut.".length)
  ) as CommandId;
  const row = registry[setting] as { label: string; default: string };
  const given = read(setting);
  const key = validShortcut(setting, given) ? given : row.default;
  const styleSetting = styleSettings[id];
  const style = styleSetting
    ? (read(styleSetting) ?? registry[styleSetting].default) === "toggle"
      ? "toggle"
      : "hold"
    : undefined;
  return {
    id,
    setting,
    label: id === "talk" ? "Room chat" : row.label,
    original: row.default,
    key,
    group: section(id),
    styleSetting,
    style,
  };
}

function slots(id: string, key: string) {
  if (!key) return [];
  return paired(id)
    ? [key, "Shift+" + key, "Ctrl+Alt+" + key, "Ctrl+Alt+Shift+" + key]
    : [key];
}
export function bindings(read: Read = () => undefined) {
  const list = commands.map((k) => binding(k, read));
  const byId = Object.fromEntries(list.map((b) => [b.id, b])) as Record<
    CommandId,
    Binding
  >;
  const byKey = new Map<string, Binding[]>();
  for (const b of list) {
    for (const name of slots(b.id, b.key)) {
      const actions = byKey.get(name) ?? [];
      actions.push(b);
      byKey.set(name, actions);
    }
  }
  return { list, byId, byKey };
}
export type Keymap = ReturnType<typeof bindings>;
export const defaults = bindings();
export function hit(map: Keymap, key: string) {
  const found = map.byKey.get(key);
  // Conflicting imported choices fail closed, especially for microphones.
  return found?.length === 1 ? found[0] : undefined;
}
export function conflict(map: Keymap, id: CommandId, key: string) {
  for (const slot of slots(id, key)) {
    const other = map.byKey.get(slot)?.find((b) => b.id !== id);
    if (other) return other;
  }
}
