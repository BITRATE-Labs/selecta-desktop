import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { frameGate, liveSize, ownOutput } from "../src/stage-delivery.ts";
import { exportLayout, readLayout, relink } from "../src/visual-exchange.ts";
test("preview pacing follows deadlines and skips stalled frames", () => {
  for (const fps of [24, 25, 30, 50, 60]) {
    const due = frameGate(fps);
    assert.equal(
      Array.from({ length: 120 }, (_, i) => due((i * 1000) / 120)).filter(
        Boolean,
      ).length,
      fps,
    );
    assert.equal(due(3000), true);
    assert.equal(due(3001), false);
  }
});
test("only the page behind Spout is Selecta's own output", () => {
  const own = (q) => ownOutput(new URLSearchParams(q));
  assert.equal(own("live=orbit&host=spout&fps=60"), true);
  assert.equal(own("live=simple&host=spout"), true);
  // OBS paces its own browser source, whatever the address says.
  assert.equal(own("live=orbit&fps=30"), false);
  assert.equal(own("layout=orbit&host=spout&fps=30"), false);
});
test("live canvas follows 16:9 source dimensions within budget", () => {
  assert.deepEqual(liveSize(2560, 1440, 1280, 720), [2560, 1440]);
  for (const w of [5000, 900, 0])
    assert.deepEqual(liveSize(w, 1440, 1280, 720), [1280, 720]);
});
const orbit = JSON.parse(
  readFileSync(new URL("../src/stage-orbit.json", import.meta.url)),
);
test("layout exchange preserves UVs, replaces private assets and removes capture", () => {
  const scene = structuredClone(orbit);
  const layer = scene.zones[0];
  delete layer.rect;
  Object.assign(layer, {
    uv: [0, 0, 0.1, 0.1],
    content: "clip",
    src: "secret.webm",
    mask: "logo.png",
    extra: "private",
  });
  Object.assign(
    scene.zones.find((z) => z.id === "laptop"),
    { content: "window" },
  );
  const data = exportLayout(scene);
  assert.doesNotMatch(JSON.stringify(data), /secret|logo.png|private|window/);
  const { layout, slots } = readLayout(data, orbit.size);
  assert.deepEqual(layout.zones[0].uv, layer.uv);
  assert.deepEqual(layout.zones.at(-1), orbit.zones.at(-1));
  assert.equal(slots.length, 2);
  assert.throws(() => relink(layout, {}, []));
  const picks = Object.fromEntries(
    slots.map((k) => [k, k.endsWith("webm") ? "new.webm" : "new.png"]),
  );
  assert.equal(
    relink(layout, picks, Object.values(picks)).zones[0].src,
    "new.webm",
  );
  assert.throws(() => readLayout(data, [1280, 720]));
  assert.throws(() => readLayout({ ...data, version: 2 }, orbit.size));
  data.layout.zones.pop();
  assert.throws(() => readLayout(data, orbit.size));
});
test("round trip preserves every built-in Orbit deck and calibration coordinate", () => {
  const { layout } = readLayout(
    JSON.parse(JSON.stringify(exportLayout(orbit))),
    orbit.size,
  );
  assert.deepEqual(layout.zones, orbit.zones);
});
test("external media names and invalid video types are rejected before applying", () => {
  for (const src of [
    "private.webm",
    "media-1.png",
    "https://example.org/a.webm",
  ]) {
    const data = exportLayout(orbit);
    Object.assign(data.layout.zones[0], { content: "clip", src });
    assert.throws(() => readLayout(data, orbit.size));
  }
});
