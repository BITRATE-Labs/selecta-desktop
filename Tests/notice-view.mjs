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
  edge = await browser(join(temp, "profile"), shots, [
    "--mute-audio",
    "--disable-gpu",
  ]);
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
  await until(has("dialog[open] .setupNote"));
  await delay(700);
  await shot("notice-first-start");
  assert.equal(await e(has(".audioNotice")), false);
  assert.equal(await e(`calls.includes("asio_drivers")`), false);
  await click("dialog[open] .primary");
  await until(has(".audioNotice") + "&&" + has("[data-id=crash-notice]"));

  // Welcome asks for the DJ name only. Nothing it does changes Live load.
  const stored = `localStorage.getItem("selecta-room-name")||""`;
  const live = `Object.entries(localStorage).filter(([k])=>/live|choices/.test(k)).join()`;
  const type = (text) => call("Input.insertText", { text });
  const press = async (key, code, text) => {
    for (const kind of ["keyDown", "keyUp"])
      await call("Input.dispatchKeyEvent", {
        type: kind,
        key,
        code: key,
        windowsVirtualKeyCode: code,
        ...(kind === "keyDown" && text ? { text } : {}),
      });
    await delay(300);
  };
  const button = (name) =>
    e(
      `[...document.querySelectorAll("dialog[open] button")].find(b=>b.innerText.trim()===${JSON.stringify(name)}).click()`,
    );
  const welcome = async (name) => {
    await open("?fresh" + (name ? "&name=" + name : ""));
    await until(`document.activeElement?.matches("dialog[open] .welcomeName")`);
    return e(live);
  };
  const done = async (name, before) => {
    assert.equal(await e(has("dialog[open]")), false);
    assert.equal(await e(stored), name);
    assert.equal(await e(live), before);
    assert.equal(await e(`localStorage.getItem("selecta-setup-v1")`), "done");
  };
  await size(1440, 900);
  let before = await welcome();
  await shot("welcome-empty");
  assert.deepEqual(
    await e(
      `[...document.querySelectorAll("dialog[open] :is(button,input,select)")].map(x=>[x.getAttribute("aria-label")||x.innerText.trim(),x.disabled])`,
    ),
    [
      ["Close", false],
      ["DJ name", false],
      ["Customize", false],
      ["Open decks", false],
    ],
  );
  assert.equal(
    await e(
      `document.activeElement.getAttribute("aria-describedby").split(" ").map(i=>document.getElementById(i).innerText).join(" ")`,
    ),
    "Optional. Other DJs see this name in rooms.",
  );
  assert.doesNotMatch(
    await e(`document.querySelector("dialog[open]").innerText`),
    /live load/i,
  );
  await press("Enter", 13, "\r");
  await done("", before);

  // Nothing is cut off in a small window with large text.
  await size(1100, 720);
  await open("?fresh&text=150");
  await until(has("dialog[open] .setupNote"));
  await shot("welcome-small");
  assert.deepEqual(
    await e(`(()=>{const d=document.querySelector("dialog[open]"),r=d.getBoundingClientRect();
      return [d.scrollHeight>d.clientHeight,d.scrollWidth>d.clientWidth,r.top<0||r.bottom>innerHeight]})()`),
    [false, false, false],
  );
  await size(1440, 900);

  before = await welcome();
  await type("  DJ   Honey ");
  await press("Enter", 13, "\r");
  await done("DJ Honey", before);

  // The field and the rule both stop at 28 characters.
  before = await welcome();
  await type("x".repeat(60));
  assert.ok(
    await e(
      "document.activeElement.scrollWidth<=document.activeElement.clientWidth",
    ),
  );
  await button("Open decks");
  await done("x".repeat(28), before);

  // Closing keeps nothing that was typed.
  before = await welcome();
  await type("Not this");
  await press("Escape", 27);
  await done("", before);

  // A saved name is filled in, and clearing it is allowed.
  before = await welcome("Alex");
  assert.equal(await e("document.activeElement.value"), "Alex");
  await press("Enter", 13, "\r");
  await done("Alex", before);
  await welcome("Alex");
  await e("document.activeElement.select()");
  await press("Delete", 46);
  await button("Open decks");
  await done("", before);

  // Customize keeps the typed name, starts with Live load and does not ask again.
  before = await welcome();
  await type("DJ Honey");
  await shot("welcome-name");
  await button("Customize");
  await until(has("dialog[open] .setupLiveLoad"));
  await shot("welcome-customize");
  assert.equal(await e(stored), "DJ Honey");
  assert.deepEqual(
    await e(`(()=>{const first=document.querySelector("dialog[open] .firstRun").querySelector("button,input,select");
      return [first.getAttribute("aria-label"),first.getAttribute("aria-pressed"),!!document.querySelector("dialog[open] input:not([type=checkbox])")]})()`),
    ["Live load", "true", false],
  );
  await button("Skip setup");
  await done("DJ Honey", before);

  // A room invite that arrives meanwhile waits for Welcome, then opens.
  await welcome();
  await e(`location.hash="join=ABC234"`);
  await delay(500);
  assert.ok(await e(has("dialog[open] .setupNote")));
  await button("Open decks");
  await until(has("dialog[open]"));
  assert.equal(await e(has(".setupNote")), false);

  // Anyone who finished setup never sees Welcome.
  await open("?");
  await delay(1000);
  assert.equal(await e(has("dialog[open]")), false);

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
