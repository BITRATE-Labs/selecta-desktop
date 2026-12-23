import { send, complain } from "./api";

// The table lives in src-tauri/src/flags.rs. See docs/Feature-flags.md.
export type Flag =
  "flx" | "asio" | "steamvr" | "beatport_signin" | "stems" | "stage" | "agent";
type Features = {
  kind: "release" | "testing";
  on: Partial<Record<Flag, boolean>>;
  list: { name: Flag; label: string; next: boolean }[];
};
let features: Features = { kind: "release", on: {}, list: [] };
export const on = (flag: Flag) => !!features.on[flag];
export const buildKind = () => features.kind;
export const loadFeatures = () =>
  send<Features>("features").then((f) => void (features = f), complain);

// Testing builds only: overrides apply at the next start.
export const featureOptions = () => features.list;
const listeners = new Set<() => void>();
export function subscribeFeatures(refresh: () => void) {
  listeners.add(refresh);
  return () => {
    listeners.delete(refresh);
  };
}
let saving = false;
export const savingFeatures = () => saving;
export async function setFeature(name: Flag, enabled: boolean) {
  if (saving) return;
  saving = true;
  listeners.forEach((refresh) => refresh());
  try {
    await send("feature_set", { name, on: enabled });
    features.list = features.list.map((f) =>
      f.name === name ? { ...f, next: enabled } : f,
    );
  } catch (error) {
    complain(error);
  } finally {
    saving = false;
    listeners.forEach((refresh) => refresh());
  }
}
export const developmentMenu = (): Record<
  string,
  { name: string; selected: boolean; run: () => void }[]
> =>
  features.list.length
    ? {
        Development: features.list.map((f) => ({
          name: f.label + (f.next === on(f.name) ? "" : " · after restart"),
          selected: f.next,
          run: () => void setFeature(f.name, !f.next),
        })),
      }
    : {};
