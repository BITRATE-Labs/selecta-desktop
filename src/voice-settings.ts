// Voice chat choices on this computer. Never sent to a room.
import keys from "./voice-keys.json" with { type: "json" };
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
const key = "selecta-voice";
export const defaults: VoiceSettings = {
  ready: false,
  listen: false,
  mode: "push",
  style: "hold",
  tail: 200,
  // Not Ctrl, Shift or Alt: held, they change what the deck keys do.
  key: "F8",
  anywhere: true,
  automatic: true,
  threshold: -40,
  hang: 400,
  gain: 1,
  noise: true,
  speakers: false,
  sounds: true,
  volume: 0.8,
  people: {},
};
const ranges: Partial<Record<keyof VoiceSettings, [number, number]>> = {
  tail: [0, 1000],
  threshold: [-70, -10],
  hang: [100, 1000],
  gain: [0, 2],
  volume: [0, 2],
};
/** Whatever is stored, a whole and safe set comes back. */
export function readVoice(stored: string | null): VoiceSettings {
  const out: VoiceSettings = { ...defaults, people: {} };
  let data: Record<string, unknown>;
  try {
    data = JSON.parse(stored ?? "{}") ?? {};
  } catch {
    return out;
  }
  for (const k of Object.keys(defaults) as (keyof VoiceSettings)[]) {
    const v = data[k];
    if (typeof v !== typeof defaults[k] || k === "people") continue;
    const range = ranges[k];
    if (range && !((v as number) >= range[0] && (v as number) <= range[1]))
      continue;
    Object.assign(out, { [k]: v });
  }
  if (!Object.hasOwn(keys, out.key)) out.key = defaults.key;
  if (out.mode !== "voice") out.mode = "push";
  if (out.style !== "toggle") out.style = "hold";
  for (const k of ["output", "mic"] as const) {
    const d = data[k] as Device | undefined;
    if (typeof d?.id === "string" && typeof d.label === "string")
      out[k] = { id: d.id, label: d.label };
  }
  for (const [who, p] of Object.entries(data.people ?? {}).slice(-200)) {
    const { volume, muted } = p as { volume: number; muted: boolean };
    if (volume >= 0 && volume <= 2)
      out.people[who] = { volume, muted: muted === true };
  }
  // Voices from speakers would hold voice activity open.
  if (out.speakers) out.mode = "push";
  return out;
}
export function loadVoice() {
  try {
    return readVoice(localStorage.getItem(key));
  } catch {
    return readVoice(null);
  }
}
export function saveVoice(settings: VoiceSettings) {
  try {
    localStorage.setItem(key, JSON.stringify(settings));
  } catch {
    /* Storage is optional. */
  }
}
/** The same device after its ID changed, or nothing. Never "Default". */
export const findDevice = (list: Device[], want?: Device) =>
  want &&
  (list.find((d) => d.id === want.id) ??
    list.find((d) => d.label && d.label === want.label));
/** Windows and the browser name one device alike, up to its USB ID. */
export const sameDevice = (label: string, name: string) =>
  !!name && label.replace(/ \([0-9a-f]{4}:[0-9a-f]{4}\)$/i, "") === name;
