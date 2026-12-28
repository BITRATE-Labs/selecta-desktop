// Voice chat choices on this computer. Never sent to a room.
import { localStorage } from "./window-storage.ts";
import { rules } from "./settings-registry.ts";
import { accepts, defaultValue } from "./settings-values.ts";
import { getSetting, setSettings } from "./settings-store.ts";
import type { GateSettings } from "./voice-gate";
import type { TalkOptions } from "./voice-talk";

export type Device = { id: string; label: string };
export type VoiceSettings = TalkOptions &
  Omit<GateSettings, "threshold"> & {
    /** Set up once. Later joins are one click. */
    ready: boolean;
    listen: boolean;
    output?: Device;
    mic?: Device;
    key: string;
    anywhere: boolean;
    automatic: boolean;
    threshold: number;
    noise: boolean;
    speakers: boolean;
    sounds: boolean;
    volume: number;
    people: Record<string, { volume: number; muted: boolean }>;
  };
const deviceKey = "selecta-voice-devices";
const fields = Object.keys(rules).filter(
  (k) => k.startsWith("voice.") && Object.hasOwn(rules[k], "default"),
);

function withPreferences(
  source: VoiceSettings,
  read: (key: string) => unknown,
) {
  const result = { ...source };
  for (const key of fields)
    Object.assign(result, { [key.slice(6)]: read(key) });
  // A temporary safety override must never replace the chosen input mode.
  if (result.speakers) result.mode = "push";
  return result;
}
export const currentVoice = (source: VoiceSettings) =>
  withPreferences(source, getSetting);

/** Equipment, setup and per-person levels never enter the settings file. */
export function readVoice(stored: string | null): VoiceSettings {
  let data: Record<string, unknown> = {};
  try {
    data = JSON.parse(stored ?? "{}") ?? {};
  } catch {
    // Invalid preferences are treated as missing.
  }
  const out = withPreferences(
    { ready: data.ready === true, people: {} } as VoiceSettings,
    (key) => {
      const v = data[key.slice(6)];
      return accepts(key, v) ? v : defaultValue(key);
    },
  );
  for (const k of ["output", "mic"] as const) {
    const d = data[k] as Device | undefined;
    if (typeof d?.id === "string" && typeof d.label === "string")
      out[k] = { id: d.id, label: d.label };
  }
  for (const [who, p] of Object.entries(data.people ?? {}).slice(-200)) {
    const { volume, muted } = (p ?? {}) as { volume?: number; muted?: boolean };
    if (typeof volume === "number" && volume >= 0 && volume <= 2)
      out.people[who] = { volume, muted: muted === true };
  }
  return out;
}
export function loadVoice() {
  let saved = null;
  try {
    saved =
      localStorage.getItem(deviceKey) ?? localStorage.getItem("selecta-voice");
  } catch {
    /* Storage is optional. */
  }
  return currentVoice(readVoice(saved));
}
export function saveVoice(next: VoiceSettings, patch: Partial<VoiceSettings>) {
  if (["ready", "mic", "output", "people"].some((k) => k in patch)) {
    try {
      const { ready, mic, output, people } = next;
      localStorage.setItem(
        deviceKey,
        JSON.stringify({ ready, mic, output, people }),
      );
    } catch {
      /* Keep using the selected equipment during the session. */
    }
  }
  setSettings(
    Object.fromEntries(
      Object.entries(patch)
        .filter(([k]) => fields.includes("voice." + k))
        .map(([k, v]) => ["voice." + k, v]),
    ),
  );
}
/** The same device after its ID changed, or nothing. Never "Default". */
export const findDevice = (list: Device[], want?: Device) =>
  want &&
  (list.find((d) => d.id === want.id) ??
    list.find((d) => d.label && d.label === want.label));
/** Windows and the browser name one device alike, up to its USB ID. */
export const sameDevice = (label: string, name: string) =>
  !!name && label.replace(/ \([0-9a-f]{4}:[0-9a-f]{4}\)$/i, "") === name;
