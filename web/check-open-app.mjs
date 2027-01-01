// A room link on the built site: the app first, the browser right after, and
// the choice that stays. The app here is a stand-in: no frame ever gets a
// selecta: address, so an installed Selecta never opens.
// Run `npm run web:build` first. Usage: node web/check-open-app.mjs [png folder]
import assert from "node:assert/strict";
import console from "node:console";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import process from "node:process";
import { setTimeout as delay } from "node:timers/promises";
import { publicCode, roomLink } from "../src/room-link.ts";
import { browser, serve } from "./cdp.mjs";

const run = mkdtempSync(join(tmpdir(), "selecta-open-app-"));
const shots = resolve(process.argv[2] ?? run);
mkdirSync(shots, { recursive: true });
const room = "42".repeat(32);
const code = publicCode(room);
const dj = "ABCD1234EFGH5678WXYZ";
const server = await serve(resolve("web/dist"));
const origin = "http://127.0.0.1:" + server.address().port;
// These visits end within milliseconds. A page kept for Back could still hold
// the database it was about to open.
const edge = await browser(join(run, "profile"), shots, [
  "--disable-back-forward-cache",
]);
const { call, evaluate: e, shot, socket } = edge.page;
const agent = (system) =>
  `Mozilla/5.0 (${system}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36`;
const windows = agent("Windows NT 10.0; Win64; x64");

// Runs before the page's own code. `app` is what the stand-in does.
function standIn(room) {
  const kept = JSON.parse(sessionStorage.getItem("check") ?? "{}");
  const check = (window.check = {
    app: "missing",
    person: true,
    focused: true,
    opened: [],
    pages: [],
    ...kept,
  });
  const keep = () => sessionStorage.setItem("check", JSON.stringify(check));
  check.pages.push(location.pathname + location.hash);
  keep();
  Object.defineProperty(Navigator.prototype, "webdriver", {
    get: () => !check.person,
  });
  const get = window.fetch;
  window.fetch = (url, options) =>
    String(url).includes("/v1/rooms")
      ? Promise.resolve(Response.json({ rooms: [room] }))
      : get(url, options);
  document.hasFocus = () => check.focused;
  Object.defineProperty(HTMLIFrameElement.prototype, "src", {
    set(address) {
      check.opened.push(address);
      keep();
      if (check.app === "installed")
        setTimeout(() => window.dispatchEvent(new Event("blur")), 200);
    },
  });
}

const requests = [];
socket.addEventListener("message", ({ data }) => {
  const m = JSON.parse(data);
  if (m.method === "Network.requestWillBeSent")
    requests.push(m.params.request.url);
});
const until = async (test, what) => {
  for (let i = 0; i < 300; i++) {
    if (await e(test).catch(() => false)) return;
    await delay(50);
  }
  await shot("timeout");
  throw Error("Timed out: " + (what ?? test));
};
const card = "!!document.querySelector('.openApp')";
const press = (id) => e(`document.querySelector('[data-id="${id}"]').click()`);
const check = () => e("window.check");
const choice = () => e("localStorage.getItem('selecta-open-links')");
/** A fresh visit. `remember` is what this device chose before. */
async function visit(link, { remember, userAgent = windows, ...state } = {}) {
  await call("Emulation.setUserAgentOverride", { userAgent });
  await call("Page.navigate", { url: origin + "/download" });
  await until(
    "location.pathname==='/download' && document.readyState==='complete'",
  );
  await e(`localStorage.clear();${remember ? `localStorage.setItem("selecta-open-links","${remember}");` : ""}
    sessionStorage.setItem("check",${JSON.stringify(JSON.stringify(state))})`);
  requests.length = 0;
  await call("Page.navigate", { url: origin + link });
}
const inBrowser = (address) =>
  until(`window.check.pages.includes(${JSON.stringify(address)})`, address);

try {
  await call("Page.enable");
  await call("Network.enable");
  await call("Network.setBlockedURLs", { urls: ["*basicbit.net*"] });
  await call("Page.addScriptToEvaluateOnNewDocument", {
    source: `(${standIn})(${JSON.stringify({
      room,
      key: "cd".repeat(32),
      name: "Night Shift",
      dj: "Test host",
      listeners: 2,
      network: "2.26-26",
      requests: true,
    })})`,
  });
  const invite = "selecta://join/" + code;

  // No app: the browser version follows by itself, with nothing remembered.
  await visit("/" + code);
  await until(card);
  await shot("card");
  await inBrowser("/app#join=" + code);
  assert.deepEqual((await check()).opened, [invite]);
  assert.equal(await choice(), null);

  // The app opened: the page waits, and the next link goes there again.
  await visit("/" + code, { app: "installed" });
  await until("window.check.opened.length===1");
  await delay(2200);
  assert.ok(await e(card), "the browser version must not play as well");
  assert.equal(await choice(), "app");
  await press("open-app");
  await until("window.check.opened.length===2");
  await visit("/l/" + code, { remember: "app" });
  await until("window.check.opened.length===1");
  await delay(2200);
  assert.ok(await e(card), "a known app may take its time");

  // The browser instead, now and next time.
  await press("open-browser");
  await until("!!document.querySelector('.room .start')");
  assert.equal(await choice(), "browser");
  await visit("/" + code, { remember: "browser" });
  await inBrowser("/app#join=" + code);
  assert.deepEqual((await check()).opened, []);

  // And back to the app from the player.
  await visit("/l/" + code, { remember: "browser" });
  await until("!!document.querySelector('.room .start')");
  await shot("player");
  await press("open-app");
  await until("window.check.opened.length===1 && " + card);
  assert.equal(await choice(), "app");

  // A private invitation stays one, and never leaves the browser.
  await visit("/#" + dj);
  await until(card);
  await shot("dj-invite-card");
  await inBrowser("/app#join=" + dj.match(/.{4}/g).join("-"));
  assert.deepEqual((await check()).opened, [
    "selecta://join/" + dj.match(/.{4}/g).join("-"),
  ]);
  assert.ok(requests.length > 0);
  for (const url of requests)
    assert.ok(!/ABCD-?1234/.test(url), "a DJ invitation left the page");

  // An older listening link, in a tab that comes forward later.
  await visit("/#listen=" + room, { focused: false });
  await until(card);
  await delay(2000);
  assert.deepEqual((await check()).opened, []);
  await e("window.dispatchEvent(new Event('focus'))");
  await until("window.check.opened.length===1");
  await inBrowser("/app#join=" + code);

  // Phones, other computers and automation go straight to the browser.
  for (const state of [
    { userAgent: agent("Macintosh; Intel Mac OS X 10_15_7") },
    { userAgent: agent("X11; Linux x86_64") },
    { userAgent: agent("Linux; Android 10; K") },
    { person: false },
  ]) {
    await visit("/" + code, state);
    await inBrowser("/app#join=" + code);
    assert.deepEqual((await check()).opened, []);
  }

  await call("Emulation.setDeviceMetricsOverride", {
    width: 390,
    height: 844,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await visit("/" + code, { remember: "app" });
  await until(card);
  await shot("card-narrow");
  assert.equal(new URL(roomLink(room)).pathname, "/" + code);
  console.log("Room links open the app first and the browser otherwise");
} finally {
  edge.close();
  server.close();
  await delay(300);
  rmSync(run, {
    recursive: true,
    force: true,
    maxRetries: 20,
    retryDelay: 200,
  });
}
