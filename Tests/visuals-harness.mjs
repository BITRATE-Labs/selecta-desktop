// Both Visuals suites use the same isolated browser, with either the static
// app or the switcher's local server supplying its rehearsal Stage.
import assert from "node:assert/strict";
import console from "node:console";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { browser, serve } from "../web/cdp.mjs";
import { mock } from "./fake-desk.mjs";
import { viewFixture } from "./view-fixture.mjs";

export async function visualDesk({
  name,
  folder,
  source,
  server,
  gpu = false,
  attempts,
  interval,
}) {
  const site = server ?? (await serve(resolve("dist")));
  let edge;
  function close() {
    edge?.close();
    site.closeAllConnections();
    site.close();
  }
  try {
    const { temp, shots } = viewFixture(name, folder);
    // browser() always mutes audio and disables GPU unless specifically requested.
    const flags = gpu ? ["--use-angle=d3d11", "--ignore-gpu-blocklist"] : [];
    edge = await browser(join(temp, "profile"), shots, flags, gpu);
    const { call, evaluate: e, shot } = edge.page;
    await call("Page.enable");
    await call("Page.addScriptToEvaluateOnNewDocument", {
      source: mock + ";\n" + source,
    });
    const url = `http://127.0.0.1:${site.address().port}/index.html?visuals`;
    const desktop = { deviceScaleFactor: 1, mobile: false };
    const resize = (width, height) =>
      call("Emulation.setDeviceMetricsOverride", { ...desktop, width, height });
    async function until(test, what = test) {
      for (let n = 0; n < attempts; n++) {
        if (await e(test)) return;
        await delay(interval);
      }
      await shot(name + "-timeout");
      throw Error("Timed out: " + what + "\n" + edge.logs.join("\n"));
    }
    async function open(width, height) {
      await resize(width, height);
      await call("Page.navigate", { url });
      await until(`!!document.querySelector('[data-id="visuals"]')`);
    }
    let checks = 0;
    const same = (...args) => (checks++, assert.deepEqual(...args));
    const ok = (...args) => (checks++, assert.ok(...args));
    async function expect(test) {
      await until(test);
      checks++;
    }
    function finish() {
      same(
        edge.logs.filter((l) => /Exception|TypeError/.test(l)),
        [],
      );
      console.log(`${checks} checks passed, pictures in ${shots}`);
    }
    return {
      edge,
      call,
      e,
      shot,
      open,
      resize,
      until,
      expect,
      same,
      ok,
      finish,
      close,
    };
  } catch (error) {
    close();
    throw error;
  }
}
