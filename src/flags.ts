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
export const developmentMenu = (): Record<
  string,
  { name: string; selected: boolean; run: () => void }[]
> =>
  features.list.length
    ? {
        Development: features.list.map((f) => ({
          name: f.label + (f.next === on(f.name) ? "" : " · after restart"),
          selected: f.next,
          run: () =>
            void send("feature_set", { name: f.name, on: !f.next }).then(
              () => void (f.next = !f.next),
              complain,
            ),
        })),
      }
    : {};
