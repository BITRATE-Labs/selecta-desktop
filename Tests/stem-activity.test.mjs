import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { runnerImport } from "vite";

const styles = {
  name: "no-styles",
  enforce: "pre",
  resolveId: (id) => (id.endsWith(".css") ? "\0none" : null),
  load: (id) => (id === "\0none" ? "" : null),
};
const {
  module: { BackgroundActivity },
} = await runnerImport("./src/stem-activity.tsx", { plugins: [styles] });
const idle = { active: false, paused: false, status: "", problem: "" };
const badge = (activity, decks, props) =>
  renderToStaticMarkup(
    createElement(BackgroundActivity, {
      activity,
      decks,
      library: idle,
      vault: idle,
      onOpen() {},
      ...props,
    }),
  );

test("the same footer button works while idle and only claims CPU for running stems", () => {
  for (const html of [
    badge(undefined),
    badge(null),
    badge(null, [{ preparing: true }]),
  ]) {
    assert.match(html, /data-idle="true"/);
    assert.doesNotMatch(html, /CPU|Generating/);
  }
  const active = badge({ cpu: 17 });
  assert.match(active, /aria-label="Background work"/);
  assert.match(active, /aria-haspopup="dialog"/);
  assert.match(
    active,
    /aria-description="Generating stems · Using 17% of total CPU"/,
  );
});

test("a pending or unavailable CPU sample differs from a measured zero", () => {
  assert.match(
    badge({}),
    /aria-description="Generating stems · Measuring CPU usage…"/,
  );
  assert.match(
    badge({ cpu: null }),
    /aria-description="Generating stems · CPU usage unavailable"/,
  );
  assert.match(
    badge({ cpu: 0 }),
    /aria-description="Generating stems · Using 0% of total CPU"/,
  );
});

test("the paused badge remains a button between sections", () => {
  const render = (activity) => badge(activity, [], { paused: true });
  assert.match(render({ cpu: 4 }), /Finishing current stem section/);
  assert.match(render({ cpu: 4 }), /Using 4% of total CPU/);
  const paused = render(null);
  assert.match(paused, /^<button type="button"/);
  assert.match(paused, /aria-description="Stem generation paused"/);
  assert.match(paused, /data-queued="true"/);
  assert.doesNotMatch(paused, /role="img"|CPU/);
});

test("the work panel uses snapshots and sends only explicit pause and resume requests", async (t) => {
  const requests = [];
  globalThis.window = Object.assign(new globalThis.EventTarget(), {
    __TAURI_INTERNALS__: {
      invoke: async (_, { req }) => requests.push(req),
    },
  });
  t.after(() => {
    delete globalThis.window;
  });
  let refreshes = 0;
  globalThis.window.addEventListener("desk-changed", () => refreshes++);
  const { module } = await runnerImport("./src/stem-work.ts");
  const read = (stems) => module.useStemWork({ stems });
  assert.equal(read().canPause, false);
  assert.equal(read({ available: false, decks: [] }).canPause, false);
  const idle = { available: true, decks: [] };
  assert.equal(read(idle).canPause, true);
  assert.equal(read(idle).active, false);
  const queued = { ...idle, decks: [{ preparing: true }] };
  assert.equal(read(queued).active, true);
  assert.equal(read(queued).status, "Queued");
  const held = read({ ...idle, decks: [{ preparing: true, paused: true }] });
  assert.equal(held.paused, false);
  assert.match(held.status, /sound load/);
  const paused = { ...queued, paused: true };
  const finishing = read({ ...paused, activity: { cpu: 4 } });
  assert.equal(finishing.active, true);
  assert.equal(finishing.paused, true);
  assert.equal(finishing.status, "Finishing current section");
  assert.equal(read(paused).active, false);
  assert.equal(read(paused).status, "Paused");
  assert.equal(
    read({ ...idle, decks: [{ error: "worker unavailable" }] }).problem,
    "worker unavailable",
  );
  assert.deepEqual(requests, []);
  await read(queued).setPaused(true);
  await read(paused).setPaused(false);
  assert.deepEqual(
    requests,
    [true, false].map((paused) => ({
      cmd: "stems",
      action: "pause_work",
      paused,
    })),
  );
  assert.equal(refreshes, 2);
  globalThis.window.__TAURI_INTERNALS__.invoke = async () => {
    throw Error("Studio unavailable");
  };
  await assert.rejects(read(queued).setPaused(true), /Studio unavailable/);
  assert.equal(refreshes, 2);
});
