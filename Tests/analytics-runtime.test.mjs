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
      setInterval: () => 0,
    }),
    document: new EventTarget(),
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
  assert.equal(mod.usagePending(), true);
  let close = mod.activate("desk");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(mod.usagePending(), false);
  assert.equal(mod.summary().ready, false);
  assert.equal(mod.configure({ enabled: true, named: false }), false);
  assert.deepEqual(actions, ["available"]);
  close();
  available = true;
  close = mod.activate("download");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(mod.summary().ready, true);
  assert.equal(mod.configure({ enabled: true, named: true }), true);
  await new Promise((resolve) => setImmediate(resolve));
  mod.download(false);
  mod.configure({ enabled: false, named: false });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(actions, [
    "available",
    "available",
    "start",
    "event",
    "event",
    "stop",
  ]);
  assert.deepEqual(calls, []);
  close();
});

test("an unavailable analytics bridge never blocks another launch prompt", async (t) => {
  const { mod } = await runtime(t, "phc_startupTEST123", async () => {
    throw Error("offline");
  });
  const close = mod.activate("desk");
  assert.equal(mod.usagePending(), true);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(mod.usagePending(), false);
  assert.equal(mod.summary().unseen, false);
  close();
});

test("the desktop shares with the DJ name once its switch was shown, and off stays off", async (t) => {
  const rows = [];
  const { mod, store } = await runtime(
    t,
    "phc_fakeprojectTEST123",
    async (_, { req }) => {
      if (req.action === "event") rows.push(req.row);
      return true;
    },
  );
  const wait = () => new Promise((resolve) => setTimeout(resolve, 5));
  const key = "selecta.usage.v1";
  const start = async (saved) => {
    rows.length = 0;
    if (saved) store.set(key, JSON.stringify(saved));
    const close = mod.activate("desk");
    await wait();
    return close;
  };
  // Never chosen, or chosen in 0.8.0 without the DJ name.
  const guest = crypto.randomUUID();
  for (const saved of [
    undefined,
    { enabled: true, named: false, scope: "guest", guest },
  ]) {
    store.delete(key);
    const close = await start(saved);
    assert.equal(mod.summary().unseen, true);
    assert.deepEqual(rows, []);
    mod.seen();
    await wait();
    assert.equal(mod.summary().unseen, false);
    assert.deepEqual(
      rows.map((r) => r.event),
      ["app_opened", "$set"],
    );
    assert.equal(rows[1].properties.$set.dj_name, "DJ Honey");
    close();
  }
  // The next start asks nothing, and a sign-in keeps sharing on.
  let close = await start();
  assert.equal(mod.summary().unseen, false);
  assert.match(rows[0].distinct_id, /^guest:/);
  const analyticsId = crypto.randomUUID();
  globalThis.account = { analyticsId, name: "DJ Honey" };
  globalThis.changed();
  await wait();
  assert.equal(rows.at(-1).distinct_id, "account:" + analyticsId);
  globalThis.account = null;
  globalThis.changed();
  await wait();
  assert.equal(rows.at(-1).distinct_id, rows[0].distinct_id);
  mod.configure({ enabled: false, named: true });
  close();
  close = await start();
  mod.seen();
  await wait();
  assert.equal(mod.summary().unseen, false);
  assert.deepEqual(rows, []);
  close();
});

const usageKey = "selecta.usage.v1";
const deskSettings = {
  registry: {
    "view.zoom": { usage: true },
    "view.pitch": { usage: true },
    "room.listed": { usage: true, hold: true },
    updates: { usage: true, external: true },
    "voice.key": {},
  },
  chosen: () => [
    "view.zoom",
    "view.pitch",
    "view.pitch",
    "view.zoom@review.stack",
    "voice.key",
    "room.listed",
    "updates",
    "unlisted",
    "toString",
    { name: "view.pitch", value: "sensitive" },
  ],
  touch: () => {},
};
const tick = () => new Promise((resolve) => setImmediate(resolve));
const enabled = { enabled: true, named: true };

test("the desk shares only chosen registry names, even across presets and restored defaults", async (t) => {
  const { getChosenSettingNames, openSettings, touchSetting } =
    await import("../src/settings-store.ts");
  const { rules } = await import("../src/settings-registry.ts");
  const writes = [];
  await openSettings(async (request) => {
    if (request.touch) writes.push(request.touch);
    return {
      values: {
        "view.zoom@keyboard.mix": 8,
        "view.zoom@review.stack": 16,
        "view.pitch@keyboard.mix": true,
        sync: false,
        updates: "off",
        "usage.settings": true,
        "room.listed": true,
        "unlisted.secret": "sensitive",
      },
      defaults: { sync: false },
      version: "0.8.1",
      about: {
        by: { "view.pitch@keyboard.mix": "app" },
        touched: [],
        seen: { "layout.Waves": "0.8.1" },
      },
    };
  });
  const { mod, calls } = await runtime(t, "phc_settingsTEST126");
  const close = mod.activate("desk", {
    registry: rules,
    chosen: getChosenSettingNames,
    touch: touchSetting,
  });
  assert.equal(mod.toggleUsage("usage.settings", true), false);
  assert.deepEqual(writes, []);
  mod.toggleUsage("usage.selecta", true);
  assert.deepEqual(
    calls.map(({ row }) => row.event),
    ["app_opened", "settings_changed"],
  );
  assert.equal(mod.toggleUsage("usage.settings", false), false);
  await tick();
  assert.deepEqual(writes, ["usage.selecta"]);
  assert.equal(calls.length, 2);
  const { row, init } = calls[1];
  assert.deepEqual(row.properties.names, ["sync", "view.zoom"]);
  assert.doesNotMatch(
    init.body,
    /keyboard|review|layout.Waves|sensitive|listed|usage.settings/,
  );
  mod.toggleUsage("usage.named", true);
  assert.equal(mod.choice().settings, true);
  assert.equal(calls.length, 3);
  assert.equal(calls[2].row.event, "$set");
  mod.toggleUsage("usage.selecta", false);
  assert.equal(mod.choice().settings, false);
  close();
});

test("an older choice keeps its scope until the DJ turns sharing back on", async (t) => {
  const events = [];
  const { mod, store } = await runtime(
    t,
    "phc_settingsTEST123",
    async (_, { req }) => {
      if (req.row?.event === "settings_changed") events.push(req.row);
      return true;
    },
  );
  let reads = 0;
  const source = {
    ...deskSettings,
    chosen: () => {
      reads++;
      return deskSettings.chosen();
    },
  };
  store.set(
    usageKey,
    JSON.stringify({ ...enabled, scope: "guest", guest: crypto.randomUUID() }),
  );
  let close = mod.activate("desk", source);
  await tick();
  assert.equal(mod.choice().enabled, true);
  assert.equal(mod.choice().settings, false);
  assert.equal(reads, 0);
  mod.toggleUsage("usage.selecta", false);
  mod.toggleUsage("usage.selecta", true);
  await tick();
  assert.equal(events.length, 1);
  assert.deepEqual(events[0].properties.names, ["view.pitch", "view.zoom"]);
  assert.doesNotMatch(
    JSON.stringify(events),
    /sensitive|review|room.listed|voice.key|unlisted/,
  );
  mod.configure({ ...enabled, settings: false });
  mod.configure({ ...enabled, settings: true });
  await tick();
  assert.equal(events.length, 1);
  assert.equal(reads, 1);
  close();
  close = mod.activate("desk", source);
  await tick();
  assert.equal(events.length, 2);
  assert.notEqual(events[1].properties.visit, events[0].properties.visit);
  globalThis.account = { analyticsId: crypto.randomUUID(), name: "Guest" };
  globalThis.changed();
  await tick();
  assert.equal(mod.choice().enabled, true);
  assert.equal(mod.choice().settings, false);
  assert.equal(events.length, 2);
  mod.configure({ enabled: false, named: false, settings: true });
  assert.deepEqual(JSON.parse(store.get(usageKey)), { enabled: false });
  mod.configure(enabled);
  await tick();
  assert.equal(events.length, 2);
  close();
});

test("the Windows default includes setting names only after the notice, with revocation before delivery", async (t) => {
  const sent = [];
  const { mod, store } = await runtime(
    t,
    "phc_settingsTEST124",
    async (_, { req }) => {
      sent.push(req);
      return true;
    },
  );
  let close = mod.activate("desk", deskSettings);
  await tick();
  assert.equal(mod.choice().settings, false);
  assert.ok(!sent.some(({ row }) => row));
  mod.seen();
  await tick();
  assert.equal(mod.choice().settings, true);
  assert.equal(
    sent.filter(({ row }) => row?.event === "settings_changed").length,
    1,
  );
  close();
  sent.length = 0;
  const saved = JSON.parse(store.get(usageKey));
  store.set(usageKey, JSON.stringify({ ...saved, settings: "true" }));
  close = mod.activate("desk", deskSettings);
  await tick();
  assert.equal(mod.choice().settings, false);
  mod.configure({ ...enabled, settings: true });
  mod.configure({ ...enabled, settings: false });
  await tick();
  assert.equal(mod.choice().enabled, true);
  assert.ok(sent.some(({ row }) => row?.event === "app_opened"));
  assert.ok(!sent.some(({ row }) => row?.event === "settings_changed"));
  close();
});

test("opting out at the desktop notice leaves both usage and settings off after restart", async (t) => {
  const sent = [];
  const { mod } = await runtime(
    t,
    "phc_settingsTEST128",
    async (_, { req }) => {
      if (req.row) sent.push(req.row);
      return true;
    },
  );
  let close = mod.activate("desk", deskSettings);
  await tick();
  assert.equal(mod.toggleUsage("usage.selecta", false), true);
  mod.seen();
  close();
  close = mod.activate("desk", deskSettings);
  await tick();
  assert.equal(mod.summary().unseen, false);
  assert.equal(mod.choice().settings, false);
  assert.deepEqual(sent, []);
  close();
});

test("library totals require active usage reporting and stay with the same visit and account", async (t) => {
  const { mod, calls } = await runtime(t, "phc_exampleTEST12345");
  const close = mod.activate("desk", deskSettings);
  assert.equal(mod.libraryReporter(), undefined);
  mod.configure({ enabled: true, named: false });
  const send = mod.libraryReporter();
  assert.ok(send);
  const reports = () => calls.filter((x) => x.row.event === "library_quality");
  const counts = {
    tracks: 70,
    credits_cleaned: 4,
    artist_missing_before: 7,
    artist_missing_after: 4,
    artist_repeated_before: 3,
    artist_repeated_after: 2,
    versions_labeled: 9,
    plain_mixes_hidden: 3,
    model_checked: 0,
    artwork_files: 50,
    artwork_checked: 20,
    artwork_found: 17,
    artwork_matched: 1,
    artwork_failed: 1,
    rules_version: 4,
  };
  send({ ...counts, path: "private" });
  assert.equal(reports().length, 0);
  send(counts);
  send({ ...counts, artwork_checked: 25 });
  assert.equal(reports().length, 1);
  const final = { ...counts, artwork_checked: 50, artwork_found: 45 };
  send(final);
  send(final);
  assert.equal(reports().length, 2);
  const { init, row } = reports()[1];
  assert.equal(row.properties.artwork_found, 45);
  assert.doesNotMatch(init.body, /private|Honey|secret/);
  mod.configure({ enabled: false, named: false });
  assert.equal(init.signal.aborted, true);
  mod.configure({ enabled: true, named: false });
  send(counts);
  const other = mod.libraryReporter();
  globalThis.account = {
    analyticsId: crypto.randomUUID(),
    name: "DJ Honey",
    id: "private",
  };
  globalThis.changed();
  mod.configure({ enabled: true, named: false });
  other(final);
  assert.equal(reports().length, 2);
  mod.libraryReporter()(final);
  assert.equal(reports().length, 3);
  close();
  const leave = mod.activate("download");
  assert.equal(mod.libraryReporter(), undefined);
  leave();
});

test("browser desk shares one filtered list, revokes independently, and never reads settings on other pages", async (t) => {
  const { mod, calls, store } = await runtime(t, "phc_settingsTEST125");
  let close = mod.activate("desk", deskSettings);
  const reports = () =>
    calls.filter(({ row }) => row.event === "settings_changed");
  mod.configure({ enabled: true, named: false, settings: true });
  assert.equal(reports().length, 1);
  const { row, init } = reports()[0];
  assert.deepEqual(row.properties.names, ["view.pitch", "view.zoom"]);
  assert.doesNotMatch(init.body, /sensitive|review|unlisted|Honey|secret/);
  mod.configure({ enabled: true, named: false, settings: false });
  assert.equal(init.signal.aborted, true);
  assert.equal(calls[0].init.signal.aborted, false);
  mod.configure({ enabled: true, named: false, settings: true });
  assert.equal(reports().length, 1);
  close();
  let reads = 0;
  for (const surface of ["radio", "download"]) {
    close = mod.activate(surface, {
      ...deskSettings,
      chosen: () => {
        reads++;
        return ["view.zoom"];
      },
    });
    assert.equal(mod.toggleUsage("usage.settings", true), false);
    mod.configure({ ...enabled });
    close();
  }
  assert.equal(reads, 0);
  assert.equal(reports().length, 1);
  close = mod.activate("desk", deskSettings);
  assert.equal(reports().length, 2);
  store.delete(usageKey);
  window.dispatchEvent(Object.assign(new Event("storage"), { key: usageKey }));
  assert.equal(reports()[1].init.signal.aborted, true);
  close();
});

test("a choice changed in another tab does not restart the visit or repeat the list", async (t) => {
  const { mod, calls, store } = await runtime(t, "phc_settingsTEST127");
  const close = mod.activate("desk", deskSettings);
  mod.configure({ enabled: true, named: false, settings: true });
  const otherTab = (next) => {
    const saved = JSON.parse(store.get(usageKey));
    store.set(usageKey, JSON.stringify({ ...saved, ...next }));
    window.dispatchEvent(
      Object.assign(new Event("storage"), { key: usageKey }),
    );
  };
  const [opened, list] = calls;
  otherTab({ named: true });
  assert.equal(mod.choice().named, true);
  assert.equal(list.init.signal.aborted, false);
  otherTab({ settings: false });
  assert.equal(list.init.signal.aborted, true);
  assert.equal(opened.init.signal.aborted, false);
  otherTab({ settings: true });
  assert.equal(mod.choice().settings, true);
  assert.deepEqual(
    calls.map(({ row }) => row.event),
    ["app_opened", "settings_changed", "$set"],
  );
  close();
});
