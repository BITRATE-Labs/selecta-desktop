// Four playing decks may not make the window build its layers again on every
// frame or beat, nor draw its tiles again on every frame. On a large screen that
// alone takes half of a 120 Hz frame. A line that moves by its style, a graph
// that is part of the page, or a label that just fits its box brings it back.
import assert from "node:assert/strict";
import console from "node:console";
import process from "node:process";
import { setTimeout as delay } from "node:timers/promises";
import { live } from "./live-desk.mjs";
import { openDesk } from "./view-fixture.mjs";

const { edge, call, e, install, navigate, until, dispose } = await openDesk(
  "window-work",
  process.argv[2],
  () => process.argv[3],
);
const spectrum = `{
  const prior=__TAURI_INTERNALS__.invoke;
  __TAURI_INTERNALS__.invoke=async(cmd,a)=>a?.req?.cmd==="spectrum"
    ?{peak:-1,rms:-9,bands:Array.from({length:30},(_,i)=>-20-i-20*Math.random())}
    :prior(cmd,a);
}`;
try {
  await install(live + spectrum);
  await navigate("library=200");
  await until("document.querySelectorAll('[data-track]').length>3");
  await e("[0,1,2,3].forEach(i=>desk.controller(i))");
  await until(
    '!!document.querySelector(".stacked .snapLanding:not([hidden])")',
  );
  await delay(1500);
  const counts = {};
  const ended = new Promise((done) =>
    edge.page.socket.addEventListener("message", ({ data }) => {
      const { method, params } = JSON.parse(data);
      if (method === "Tracing.dataCollected")
        for (const { name } of params.value)
          counts[name] = (counts[name] ?? 0) + 1;
      if (method === "Tracing.tracingComplete") done();
    }),
  );
  await call("Tracing.start", {
    traceConfig: {
      includedCategories: [
        "blink",
        "devtools.timeline",
        "disabled-by-default-devtools.timeline",
      ],
    },
  });
  await delay(3000);
  await call("Tracing.end");
  await ended;
  const frames = counts.Layerize;
  const layers = counts["PaintArtifactCompositor::Update"] ?? 0;
  const tiles = counts.RasterTask ?? 0;
  console.log({ frames, layers, tiles });
  assert.ok(frames > 30, "The window draws");
  assert.ok(layers < 15, `Layers built ${layers} times in 3 seconds`);
  assert.ok(tiles < frames + 60, `${tiles} tiles drawn in ${frames} frames`);
} finally {
  await dispose();
}
