import pkg from "../package.json" with { type: "json" };

// Minimal desk for headless view checks. Rust tests exercise the real migration,
// change list, native guards and disk persistence.
export function fakeSettings(
  op,
  storage = globalThis.localStorage,
  version = pkg.version,
) {
  const key = "test.settings";
  const state = JSON.parse(storage.getItem(key) || "null") ?? {
    version,
    defaults: { analysis_bpm: { min: 90, max: 200 } },
    about: null,
    values: {},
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

// View fixtures evaluate this code in the app, without Node imports.
export const browserSettings = `(op)=> (${fakeSettings})(op,localStorage,${JSON.stringify(pkg.version)})`;
