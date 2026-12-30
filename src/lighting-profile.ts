import {
  channelCount,
  maxProfile,
  profileId,
  readChannel,
  validOverrides,
} from "./lighting-wire.ts";

export type LightingControl = {
  channel: number;
  label: string;
  initial: number;
} & (
  | {
      min: number;
      max: number;
      options?: never;
      display?: { factor: number; decimals: number; suffix?: string };
    }
  | { options: string[]; min?: never; max?: never; display?: never }
);
export type LightingGroup = {
  name: string;
  bank: string;
  controls: LightingControl[];
};
export type LightingProfile = {
  format: "selecta-lights";
  version: 1;
  id: number;
  name: string;
  groups: LightingGroup[];
};

export const profileKey = "selecta-lighting-profile-v1";
export const profileLimit = 128 * 1024;

function label(text: unknown): text is string {
  return (
    typeof text === "string" &&
    text.length > 0 &&
    text.length <= 48 &&
    text.trim() === text &&
    !/[\p{Cc}\p{Cf}]/u.test(text)
  );
}

function validControl(c: LightingControl) {
  if (
    !c ||
    !label(c.label) ||
    !Number.isInteger(c.channel) ||
    c.channel < 1 ||
    c.channel > channelCount ||
    !Number.isFinite(c.initial)
  )
    return false;
  if (c.options !== undefined) {
    return (
      Array.isArray(c.options) &&
      c.options.length >= 2 &&
      c.options.length <= 10 &&
      c.options.every(label) &&
      new Set(c.options).size === c.options.length &&
      Number.isInteger(c.initial) &&
      c.initial >= 0 &&
      c.initial < c.options.length &&
      c.min === undefined &&
      c.max === undefined &&
      c.display === undefined
    );
  }
  const d = c.display;
  return (
    (d === undefined ||
      (d !== null &&
        Number.isFinite(d.factor) &&
        d.factor > 0 &&
        d.factor <= 10000 &&
        Number.isInteger(d.decimals) &&
        d.decimals >= 0 &&
        d.decimals <= 4 &&
        (d.suffix === undefined ||
          (label(d.suffix) && d.suffix.length <= 6)))) &&
    Number.isFinite(c.min) &&
    Number.isFinite(c.max) &&
    c.min >= -1e6 &&
    c.max <= 1e6 &&
    c.max > c.min &&
    c.min <= c.initial &&
    c.initial <= c.max
  );
}

/** Import data only. No executable actions, paths or transport destinations. */
export function parseProfile(text: string): LightingProfile {
  if (text.length > profileLimit) throw Error("Lighting profile is too large.");
  const input = JSON.parse(text) as LightingProfile;
  if (
    input?.format !== "selecta-lights" ||
    input.version !== 1 ||
    !Number.isInteger(input.id) ||
    input.id < 1 ||
    input.id > maxProfile ||
    !label(input.name) ||
    !Array.isArray(input.groups) ||
    !input.groups.length
  )
    throw Error("Choose a Selecta lighting profile.");
  const channels = new Set<number>();
  const names = new Set<string>();
  const groups = input.groups.map((g) => {
    if (
      !g ||
      !label(g.bank) ||
      !label(g.name) ||
      !Array.isArray(g.controls) ||
      !g.controls.length ||
      g.controls.length > 24
    )
      throw Error("Invalid lighting group.");
    const key = JSON.stringify([g.bank, g.name]);
    if (names.has(key)) throw Error("Duplicate lighting group.");
    names.add(key);
    const controls = g.controls.map((c) => {
      if (!validControl(c))
        throw Error("Check the controls in " + g.name + ".");
      if (channels.has(c.channel))
        throw Error("Duplicate lighting channel " + c.channel + ".");
      channels.add(c.channel);
      const base = { channel: c.channel, label: c.label, initial: c.initial };
      if (c.options) return { ...base, options: c.options };
      const slider = { ...base, min: c.min, max: c.max };
      if (!c.display) return slider;
      const { factor, decimals, suffix } = c.display;
      return {
        ...slider,
        display: { factor, decimals, ...(suffix ? { suffix } : {}) },
      };
    });
    return { name: g.name, bank: g.bank, controls };
  });
  return {
    format: input.format,
    version: 1,
    id: input.id,
    name: input.name,
    groups,
  };
}

/** A look from a different patch must never silently move the wrong faders. */
export function fitsProfile(data?: string, patch?: LightingProfile) {
  if (!data) return true;
  if (!patch || !validOverrides(data) || profileId(data) !== patch.id)
    return false;
  const known = new Set(
    patch.groups.flatMap((g) => g.controls.map((c) => c.channel)),
  );
  for (let n = 1; n <= channelCount; n++)
    if (readChannel(data, n) !== undefined && !known.has(n)) return false;
  return true;
}

export function channelLabel(control: LightingControl, byte: number) {
  if (control.options) {
    const i = Math.min(
      control.options.length - 1,
      Math.floor((byte * control.options.length) / 255),
    );
    return control.options[i];
  }
  const value = control.min + ((control.max - control.min) * byte) / 255;
  if (control.display) {
    const { factor, decimals, suffix } = control.display;
    return String(Number((value * factor).toFixed(decimals))) + (suffix ?? "");
  }
  return String(Number(value.toFixed(3)));
}

export function channelByte(c: LightingControl, value: number) {
  return Math.round(
    255 *
      (c.options
        ? (value + 0.5) / c.options.length
        : (value - c.min) / (c.max - c.min)),
  );
}
