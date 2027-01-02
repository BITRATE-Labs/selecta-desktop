import { send, complain, onSettingsChanged } from "./api";
import { takeEarly } from "./early";

// The table lives in src-tauri/src/flags.rs. See docs/Feature-flags.md.
export type Flag =
  "flx" | "asio" | "steamvr" | "beatport_signin" | "stems" | "stage" | "agent";
type Features = {
  kind: "release" | "testing";
  development?: boolean;
  candidate?: boolean;
  installation?: "portable" | "installed";
  on: Partial<Record<Flag, boolean>>;
  list: { name: Flag; label: string; next: boolean }[];
};
let features: Features = { kind: "release", on: {}, list: [] };
export const on = (flag: Flag) => !!features.on[flag];
export const buildKind = () => features.kind;
export const candidateBuild = () =>
  !!features.candidate || import.meta.env?.MODE === "candidate";
export const developmentBuild = () =>
  candidateBuild() || features.kind === "testing" || !!features.development;
export const installation = () => features.installation;
export const loadFeatures = () =>
  (takeEarly<Features>("features") ?? send<Features>("features")).then(
    (f) => void (features = f),
    complain,
  );
// An agent may change an override: read the list again.
if (typeof window !== "undefined") onSettingsChanged(() => void loadFeatures());

// Testing builds only: overrides apply at the next start.
let saving = false;
async function setFeature(name: Flag, enabled: boolean) {
  if (saving) return;
  saving = true;
  try {
    await send("feature_set", { name, on: enabled });
    features.list = features.list.map((f) =>
      f.name === name ? { ...f, next: enabled } : f,
    );
  } catch (error) {
    complain(error);
  } finally {
    saving = false;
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
