import { settingKeys } from "../src/settings-values.ts";
import pkg from "../package.json" with { type: "json" };

// How a profile from before paused loads, or one with the Selecta style, starts.
export const selectaStyle = {
  "load.mode": true,
  "load.practicePlay": true,
  "load.firstAtZero": true,
  ...Object.fromEntries(
    settingKeys("view.transport").map((key) => [key, "snap"]),
  ),
};

// Minimal desk for headless view checks. Rust tests exercise the real migration,
// change list, native guards and disk persistence.
export function fakeSettings(
  op,
  storage = globalThis.localStorage,
  version = pkg.version,
  given = {},
) {
  const key = "test.settings";
  const state = JSON.parse(storage.getItem(key) || "null") ?? {
    version,
    defaults: { analysis_bpm: { min: 90, max: 200 } },
    about: null,
    values: { ...given },
  };
  // The browser fixture injects this function with toString(), so its helpers
  // travel with it.
  function firstRun() {
    state.about = {
      from: op.from,
      shown: version,
      done: [],
      by: {},
      touched: [],
      seen: {},
      told: [],
    };
    for (const [k, v] of Object.entries(op.first))
      if (!k.startsWith("browse.columns@")) state.values[k] = v;
    Object.assign(state.values, op.retained);
  }

  function applyEdits() {
    for (const [k, v] of Object.entries(op.set ?? {})) {
      if (op.app) {
        if (!(k in state.values) || state.about.by[k])
          state.about.by[k] = "app";
      } else delete state.about.by[k];
      state.values[k] = v;
    }
    for (const k of op.clear ?? []) {
      delete state.values[k];
      delete state.about.by[k];
    }
  }

  if (!state.about && op.first) firstRun();
  if (state.about) {
    applyEdits();
    if (op.seen) state.about.seen[op.seen] = version;
    if (op.touch && !state.about.touched.includes(op.touch))
      state.about.touched.push(op.touch);
    if (op.shown) state.about.shown = version;
    storage.setItem(key, JSON.stringify(state));
  }
  return state;
}

// View fixtures evaluate this code in the app, without Node imports. Only
// ?fresh starts with the shipped defaults.
export const browserSettings = `(op)=> (${fakeSettings})(op,localStorage,${JSON.stringify(pkg.version)},new URLSearchParams(location.search).has("fresh")?{}:${JSON.stringify(selectaStyle)})`;
