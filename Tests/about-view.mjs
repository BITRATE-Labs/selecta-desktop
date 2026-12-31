// Run against a disposable desk. Capture the requested destination without
// launching the system browser or opening a real tab.
import assert from "node:assert/strict";
import console from "node:console";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { build } from "vite";
import pkg from "../package.json" with { type: "json" };
import { page } from "../web/src/commands.ts";
import { mock } from "./fake-desk.mjs";
import { updates } from "./fake-updates.mjs";
import { openDesk } from "./view-fixture.mjs";

const { version } = pkg;
const { install, navigate, e, shot, until, size, dispose, edge } =
  await openDesk("about", undefined, async (temp) => {
    // The web desk uses the same UI with no Tauri globals.
    const bridge = join(temp, "bridge.mjs");
    writeFileSync(
      bridge,
      "export const invoke = (...args) => window.aboutInvoke(...args);",
    );
    const outDir = join(temp, "dist");
    await build({
      logLevel: "error",
      resolve: { alias: { "@tauri-apps/api/core": bridge } },
      build: { outDir },
    });
    return outDir;
  });

const button = (id) => `document.querySelector('[data-id="${id}"]')`;
const click = async (id) => {
  await until(button(id) + "?.matches(':enabled')");
  await e(button(id) + ".click()");
};
async function about(query) {
  await navigate(query);
  await until("!!document.querySelector('.mixer')");
  await e(
    "if (document.querySelector('.menuTrigger').offsetWidth) document.querySelector('.menuTrigger').click()",
  );
  await click("menu-Help");
  await until("!!" + button("about-selecta"));
  assert.equal(
    await e(button("about-selecta") + ".innerText"),
    "About Selecta…",
  );
  assert.doesNotMatch(
    await e("document.querySelector('.menuList').innerText"),
    /Version and updates/,
  );
  await click("about-selecta");
  await until(
    `!!document.querySelector('dialog[open][aria-label="About Selecta"]')`,
  );
  assert.deepEqual(await e("opened"), []);
  assert.equal(
    await e(
      "document.querySelector('dialog[open]').scrollWidth <= document.querySelector('dialog[open]').clientWidth",
    ),
    true,
  );
}

try {
  await install(
    mock +
      updates +
      `
    const original = window.__TAURI_INTERNALS__.invoke;
    const web = ask.has("browser");
    if (web) delete window.__TAURI_INTERNALS__;
    window.opened = [];
    window.open = (...args) => { opened.push(args); };
    window.aboutInvoke = async (cmd, args) => {
      const req = args?.req;
      if (req?.cmd === "repository_page") {
        if (web) return (${page.repository_page.toString()})(args);
        opened.push(req);
        if (ask.has("manual") && opened.length === 1)
          throw Error("Windows couldn’t open your browser.");
        return;
      }
      if (req?.cmd === "updates") {
        if (ask.has("update")) return window.updates(req);
        if (web) throw Error("Desktop updates requested on the web");
        if (ask.has("offline")) throw Error("Update service unavailable");
        return {policy:"off",configured:!ask.has("manual"),current:{app:"1.2.3"}};
      }
      return original(cmd, args);
    };
  `,
  );
  await about("playing");
  await until("!!" + button("update-policy"));
  assert.match(
    await e(button("update-build") + ".innerText"),
    /Version 1\.2\.3/,
  );
  await shot("about-windows");
  await click("about-repository");
  assert.deepEqual(await e("opened"), [{ cmd: "repository_page" }]);
  await click("about-diagnostics");
  await until(
    `!!document.querySelector('dialog[open][aria-label="Diagnostics"]')`,
  );
  assert.equal(await e("document.querySelectorAll('dialog[open]').length"), 1);

  await about("manual");
  await until("!!" + button("update-offline"));
  await click("about-repository");
  await until(
    `document.querySelector('dialog[open] [role=alert]')?.innerText.includes("Windows couldn’t open your browser.")`,
  );
  await click("about-repository");
  await until(`!document.querySelector('dialog[open] [role=alert]')`);
  assert.equal(await e("opened.length"), 2);

  await size(960, 720);
  await about("offline&text=150");
  await until(
    `document.querySelector('dialog[open] [role="alert"]')?.innerText.includes("Update service unavailable")`,
  );
  assert.ok(
    (await e(button("update-build") + ".innerText")).includes(
      "Version " + version,
    ),
  );
  await click("about-notes");
  await until("!!" + button("update-notes"));

  await about("browser");
  assert.equal(
    await e(
      "!!" +
        button("update-policy") +
        "||!!" +
        button("about-diagnostics") +
        "||!!document.querySelector('dialog[open] [role=alert]')",
    ),
    false,
  );
  assert.ok(
    (await e(button("update-build") + ".innerText")).includes(
      "Version " + version,
    ),
  );
  await shot("about-web");
  await click("about-repository");
  assert.deepEqual(await e("opened"), [
    [
      "https://github.com/BITRATE-Labs/selecta-desktop",
      "_blank",
      "noopener,noreferrer",
    ],
  ]);
  await click("about-notes");
  await until("!!" + button("update-notes"));

  // Update and restart holds the window until Selecta closes.
  const locked = `document.querySelector('dialog[open]')?.dataset.dismissal === "locked"`;
  const text = "document.querySelector('dialog[open]')?.innerText";
  await size(1280, 800);
  await about("update=40&notify&summary=New%20things");
  await until("!!" + button("update-restart"));
  assert.equal(
    await e(button("update-restart") + ".innerText"),
    "Update and restart",
  );
  await shot("update-available");
  await click("update-restart");
  await until(locked + " && up.busy");
  await until(text + `.includes("Downloading 40%")`);
  await e(button("about-close") + ".click()");
  assert.equal(await e("!!" + button("about-close")), true, "stays open");
  await shot("update-locked");
  await e("finish()");
  await until("window.restarted");
  assert.equal(await e("approvedSession == null"), true);

  // A download for later still offers the restart once it is ready.
  await about("update=40&notify");
  await click("update-prepare");
  await until("up.busy");
  assert.equal(await e(locked), false);
  await e("finish()");
  await until(button("update-restart") + `?.innerText === "Restart"`);
  await shot("update-ready");
  assert.equal(await e("!!window.restarted"), false);
  await click("update-restart");
  await until("window.restarted");

  // Off stops only the automatic checks.
  await about("update=40&off");
  await click("update-check");
  await click("update-restart");
  await until("up.busy");
  await e("finish()");
  await until("window.restarted");

  // A set asks first. A deck that starts during the download asks again.
  await about("update=40&notify&playing");
  await click("update-restart");
  await until(text + `.includes("stop playback")`);
  assert.equal(await e("up.busy"), false);
  await shot("update-confirm");
  await click("update-restart");
  await until("up.busy");
  await e("void (snap.view.board.decks[0].starts++, snap.token++)");
  await delay(300);
  await e("finish()");
  await until("!up.busy && !(" + locked + ")");
  assert.equal(await e("!!window.restarted"), false);
  await click("update-restart");
  await until("window.restarted");
  assert.ok(await e("approvedSession.decks.some((d) => d[3])"));
  assert.deepEqual(edge.logs, []);
  console.log("About Selecta passed on desktop and browser fixtures.");
} finally {
  await dispose();
}
