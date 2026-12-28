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
  module: { StemActivity },
} = await runnerImport("./src/stem-activity.tsx", { plugins: [styles] });
const badge = (activity, decks) =>
  renderToStaticMarkup(createElement(StemActivity, { activity, decks }));

test("only running stem generation adds a focusable footer hint", () => {
  assert.equal(badge(undefined), "");
  assert.equal(badge(null), "");
  assert.equal(badge(null, [{ preparing: true }]), "");
  const active = badge({ cpu: 17 });
  assert.match(active, /tabindex="0"/);
  assert.match(active, /aria-label="Generating stems"/);
  assert.match(active, /data-hint="Generating stems"/);
  assert.match(active, /aria-description="Using 17% of total CPU"/);
});

test("a pending or unavailable CPU sample differs from a measured zero", () => {
  assert.match(badge({}), /aria-description="Measuring CPU usage…"/);
  assert.match(
    badge({ cpu: null }),
    /aria-description="CPU usage unavailable"/,
  );
  assert.match(badge({ cpu: 0 }), /aria-description="Using 0% of total CPU"/);
});
