import { build } from "esbuild";
import { test } from "node:test";
import assert from "node:assert/strict";

async function runtime(t, token, native) {
  const calls = [];
  const store = new Map([
    ["selecta-room-name", "DJ Honey"],
    ["usage_settings", '{"enabled":true}'],
  ]);
  const fake = {
    ...(native ? { __TAURI_INTERNALS__: { invoke: native } } : {}),
    window: Object.assign(new EventTarget(), {
      __TAURI_INTERNALS__: { invoke: native },
    }),
    localStorage: {
      setItem: (k, v) => store.set(k, v),
      removeItem: (k) => store.delete(k),
      getItem: (k) => store.get(k) ?? null,
    },
    location: {
      origin: "https://selecta.basicbit.net",
      href: "https://selecta.basicbit.net/app#join=secret",
    },
    fetch: async (url, init) => {
      calls.push({ url, init, row: JSON.parse(init.body) });
      throw new Error("offline");
    },
    account: null,
    changed: null,
  };
  for (const [key, value] of Object.entries(fake)) {
    const prior = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, {
      value,
      writable: true,
      configurable: true,
    });
    t.after(() =>
      prior
        ? Object.defineProperty(globalThis, key, prior)
        : delete globalThis[key],
    );
  }
  const { outputFiles } = await build({
    entryPoints: ["src/analytics-runtime.ts"],
    write: false,
    bundle: true,
    platform: "node",
    format: "esm",
    define: {
      "import.meta.env.PROD": "true",
      "import.meta.env.VITE_SELECTA_POSTHOG_REGION": '"eu"',
      "import.meta.env.VITE_SELECTA_POSTHOG_TOKEN": JSON.stringify(token),
    },
    plugins: [
      {
        name: "identity",
        setup(b) {
          b.onResolve({ filter: /^\.\/account$/ }, () => ({
            path: "mock",
            namespace: "mock",
          }));
          b.onLoad({ filter: /.*/, namespace: "mock" }, () => ({
            contents:
              "export const accountIdentity=()=>globalThis.account; export const subscribeAccount=cb=>{globalThis.changed=cb;return ()=>{};}",
          }));
        },
      },
    ],
  });
  const mod = await import(
    "data:text/javascript;base64," +
      Buffer.from(outputFiles[0].contents).toString("base64")
  );
  return { mod, calls, store };
}
test("no project means no prompt, identifier or analytics traffic", async (t) => {
  const { mod, calls, store } = await runtime(t, "");
  mod.activate("download");
  assert.equal(mod.summary().ready, false);
  assert.equal(mod.configure({ enabled: true, named: true }), false);
  mod.download(false);
  assert.equal(store.has("selecta.usage.v1"), false);
  assert.deepEqual(calls, []);
});
test("browser delivery across restarts, names, account switches and cross-tab revocation", async (t) => {
  const { mod, calls, store } = await runtime(t, "phc_exampleTEST12345");
  let close = mod.activate("download");
  mod.download(false);
  assert.deepEqual(calls, []);
  mod.configure({ enabled: true, named: false });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://eu.i.posthog.com/i/v0/e/");
  assert.equal(calls[0].init.credentials, "omit");
  assert.equal(calls[0].init.referrerPolicy, "no-referrer");
  assert.equal(calls[0].init.redirect, "error");
  assert.doesNotMatch(calls[0].init.body, /Honey|secret/);
  const guest = mod.reportingId();
  close();
  close = mod.activate("download");
  assert.equal(mod.reportingId(), guest);
  assert.equal(calls.at(-1).row.properties.partial, false);
  mod.configure({ enabled: true, named: true });
  assert.equal(calls.at(-1).row.properties.$set.dj_name, "DJ Honey");
  mod.configure({ enabled: true, named: false });
  assert.deepEqual(calls.at(-1).row.properties.$unset, ["dj_name"]);
  globalThis.account = {
    analyticsId: crypto.randomUUID(),
    name: "DJ Honey",
    id: "private",
  };
  globalThis.changed();
  assert.equal(mod.reportingId(), "");
  mod.configure({ enabled: true, named: false });
  assert.equal(mod.reportingId(), "account:" + globalThis.account.analyticsId);
  assert.doesNotMatch(calls.at(-1).init.body, /private|Honey|secret/);
  const n = calls.length;
  store.delete("selecta.usage.v1");
  window.dispatchEvent(
    Object.assign(new Event("storage"), { key: "selecta.usage.v1" }),
  );
  assert.equal(calls.at(-1).init.signal.aborted, true);
  mod.download(true);
  assert.equal(calls.length, n);
  assert.equal(mod.reportingId(), "");
  close();
});

test("desktop skips unavailable lab profiles and revocation discards queued IPC", async (t) => {
  const actions = [];
  let available = false;
  const { mod, calls } = await runtime(
    t,
    "phc_fakeprojectTEST123",
    async (_, { req }) => {
      actions.push(req.action);
      return available;
    },
  );
  let close = mod.activate("desk");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(mod.summary().ready, false);
  assert.equal(mod.configure({ enabled: true, named: false }), false);
  assert.deepEqual(actions, ["available"]);
  close();
  available = true;
  close = mod.activate("download");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(mod.summary().ready, true);
  assert.equal(mod.configure({ enabled: true, named: false }), true);
  await new Promise((resolve) => setImmediate(resolve));
  mod.download(false);
  mod.configure({ enabled: false, named: false });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(actions, [
    "available",
    "available",
    "start",
    "event",
    "stop",
  ]);
  assert.deepEqual(calls, []);
  close();
});
