// Prompts that open by themselves in the real UI with a fake backend, in
// headless Edge: the controller's audio offer, the first start and a crash.
// Run `npm run build` first. Usage: node Tests/notice-view.mjs [png folder]
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { browser, serve } from "../web/cdp.mjs";
import { mock } from "./fake-desk.mjs";
const temp = mkdtempSync(join(tmpdir(), "selecta-notice-"));
const shots = resolve(process.argv[2] ?? temp);
mkdirSync(shots, { recursive: true });
const server = await serve(resolve("dist"));
let edge;
try {
  edge = await browser(join(temp, "profile"), shots, ["--mute-audio"]);
  const { call, evaluate: e, shot } = edge.page;
  const size = (width, height) =>
    call("Emulation.setDeviceMetricsOverride", {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: false,
    });
  const until = async (test) => {
    for (let n = 0; n < 100; n++) {
      if (await e(test)) return delay(300);
      await delay(100);
    }
    throw Error("Timed out: " + test);
  };
  const open = async (query) => {
    await call("Page.navigate", {
      url: `http://127.0.0.1:${server.address().port}/index.html${query}`,
    });
    await until(`!!document.querySelector(".mixer")`);
  };
  const has = (selector) =>
    `!!document.querySelector(${JSON.stringify(selector)})`;
  const click = (selector) =>
    e(`document.querySelector(${JSON.stringify(selector)}).click()`);
  await call("Page.enable");
  await call("Page.addScriptToEvaluateOnNewDocument", { source: mock });

  // The offer never lies over the mixer, and every answer can be reached.
  const clear = async (name) => {
    for (const [w, h] of [
      [1920, 1080],
      [1440, 900],
      [1366, 768],
      [1280, 720],
      [1100, 720],
    ]) {
      await size(w, h);
      await delay(400);
      await shot(`notice-${name}-${w}`);
      const found = await e(`(()=>{
        const box=document.querySelector(".audioNotice"),n=box.getBoundingClientRect();
        const covers=q=>[...document.querySelectorAll(q)].filter(x=>{const r=x.getBoundingClientRect();return r.width&&r.right>n.left&&r.left<n.right&&r.bottom>n.top&&r.top<n.bottom}).length;
        return {mixer:covers(".mixer :is(button,input,select)"),library:covers(".crate"),
          outside:n.left<0||n.top<0||n.right>innerWidth||n.bottom>innerHeight,hidden:box.scrollHeight-box.clientHeight}})()`);
      assert.deepEqual(
        found,
        { mixer: 0, library: found.library, outside: false, hidden: 0 },
        `${name} at ${w}x${h}`,
      );
      assert.ok(found.library > 0);
    }
  };
  await size(1100, 720);
  await open("?flx&playing");
  await until(has(".audioNotice"));
  await clear("offer");
  await click("[data-id=asio-offer-yes]");
  await until(has("[data-id=stop-first]"));
  await clear("stop");

  // On a first start the offer waits for Welcome.
  await size(1100, 720);
  await open("?fresh&flx&crash");
  await until(has("dialog[open] .setupWelcome"));
  await delay(700);
  await shot("notice-first-start");
  assert.equal(await e(has(".audioNotice")), false);
  assert.equal(await e(`calls.includes("asio_drivers")`), false);
  await click("dialog[open] .setupWelcome .primary");
  await until(has(".audioNotice"));

  // A dialog opened while the drivers are read hides the offer, not loses it.
  await open("?flx&slow=1500");
  await until(`calls.includes("asio_drivers")`);
  await click("[data-id=audio]");
  await until(has("dialog[open]"));
  await delay(1700);
  assert.equal(await e(has(".audioNotice")), false);
  await click("[data-id=bus-close]");
  await until(has(".audioNotice"));

  // The crash message and the previous room's message are both readable.
  await open("?crash&startroom&empty");
  await until(has(".startupNotice") + "&&" + has("[data-id=crash-notice]"));
  await shot("notice-crash-room");
  assert.ok(
    await e(`(()=>{
      const box=q=>document.querySelector(q).getBoundingClientRect();
      return box("[data-id=crash-notice]").bottom<=box(".startupNotice").top})()`),
    "the room message covers the crash message",
  );

  // Eight decks are remembered, not four.
  for (const [n, checked, partly] of [
    [8, true, false],
    [4, false, true],
    [0, false, false],
  ]) {
    await open("?remember=" + n);
    await e(
      `[...document.querySelectorAll("button")].find(b=>b.innerText.trim()==="File").click()`,
    );
    await until(
      `[...document.querySelectorAll("button")].some(b=>b.innerText.includes("Settings…"))`,
    );
    await e(
      `[...document.querySelectorAll("button")].find(b=>b.innerText.includes("Settings…")).click()`,
    );
    await until(has("[data-id=settings-decks]"));
    // Only the close question that applies is offered.
    assert.deepEqual(
      await e(
        `["confirm_close","tray_ask"].map(k=>!!document.querySelector('[data-keys="'+k+'"]'))`,
      ),
      [true, false],
    );
    await click("[data-id=settings-decks]");
    await until(has("[data-id=load-sync]"));
    assert.deepEqual(
      await e(
        `(()=>{const x=document.querySelector("[data-id=load-sync]");return [x.checked,x.indeterminate]})()`,
      ),
      [checked, partly],
      n + " decks",
    );
  }
  assert.deepEqual(edge.logs, []);
  console.log("Notice checks passed. Pictures: " + shots);
} finally {
  edge?.close();
  server.close();
}
