// What the real Stage page tells Selecta about itself, in headless Edge with
// a stand-in for the object OBS gives a Browser Source. Run `npm run build`
// first. Only a real OBS can show that it sends these events and keeps the
// event stream going for a hidden source.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { extname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { browser } from "../web/cdp.mjs";
const temp = mkdtempSync(join(tmpdir(), "selecta-report-"));
const simple = JSON.parse(readFileSync("src/stage-simple.json", "utf8"));
const types = { ".js": "text/javascript", ".css": "text/css" };
let reports = [];
let asked = [];
let shows = {};
let sending = true;
const streams = new Set();
const event = (first) =>
  `data: ${JSON.stringify({ at: 1, count: 0, decks: [], ...(first ? { shows } : {}) })}\n\n`;
const server = createServer((req, res) => {
  const url = new URL(req.url, "http://x");
  const name = url.pathname.replace(/^\/token\//, "");
  if (name === "state") {
    asked.push(url.searchParams);
    res.writeHead(200, { "content-type": "text/event-stream" });
    if (sending) res.write(event(true));
    streams.add(res);
    res.on("close", () => streams.delete(res));
    return;
  }
  if (name === "seen") {
    reports.push({ line: url.search.slice(1), at: performance.now() });
    res.writeHead(204).end();
    return;
  }
  const file = name === "" ? "stage.html" : name;
  try {
    const body = readFileSync(join(resolve("dist"), file));
    res.writeHead(200, { "content-type": types[extname(file)] ?? "text/html" });
    res.end(body);
  } catch {
    res.writeHead(404).end();
  }
}).listen(0, "127.0.0.1");
await new Promise((ok) => server.once("listening", ok));
const tick = setInterval(() => {
  if (sending) for (const res of streams) res.write(event(false));
}, 33);
const say = () => {
  for (const res of streams) res.write(event(true));
};
const obs = `
window.painter=requestAnimationFrame.bind(window);
window.requestAnimationFrame=f=>window.stuck?0:painter(f);
window.obsstudio={getStatus:f=>window.hung||f({streaming:!!window.air,recording:false})};
window.tell=(what,on)=>dispatchEvent(new CustomEvent("obsSource"+what+"Changed",{detail:{[what.toLowerCase()]:on}}));`;
let edge;
let checks = 0;
const ok = (...args) => (checks++, assert.ok(...args));
const same = (...args) => (checks++, assert.deepEqual(...args));
try {
  edge = await browser(join(temp, "profile"), temp, [
    "--mute-audio",
    "--disable-gpu",
  ]);
  const { call, evaluate: e } = edge.page;
  await call("Page.enable");
  const { identifier } = await call("Page.addScriptToEvaluateOnNewDocument", {
    source: obs,
  });
  const go = (query) =>
    call("Page.navigate", {
      url: `http://127.0.0.1:${server.address().port}/token/${query}`,
    });
  // The next report that answers the test.
  const next = async (what, test) => {
    reports = [];
    for (let n = 0; n < 200; n++) {
      const hit = reports.find(({ line }) =>
        test(Object.fromEntries(new URLSearchParams(line))),
      );
      if (hit) return (checks++, hit.line);
      await delay(40);
    }
    throw Error(`No report: ${what}. Last: ${reports.at(-1)?.line}`);
  };

  await go("?live=simple");
  await next("nothing taken", (r) => r.picture === "nothing" && r.take === "0");
  same(
    [asked[0].get("host"), asked[0].get("live"), asked[0].get("monitor")],
    ["obs", "simple", null],
  );
  // OBS does not say where a page is until that changes.
  ok(!(await next("anything", () => true)).includes("active="));

  shows = { simple: { revision: 3, layout: simple, fadeMs: 0 } };
  say();
  await next("the Take", (r) => r.picture === "scene" && r.take === "3");
  await e(`tell("Visible",true);tell("Active",true)`);
  const line = await next(
    "on program",
    (r) => r.active === "1" && r.visible === "1" && +r.paints > 0,
  );
  // The shape the desk's own test reads.
  assert.match(
    line,
    /^page=[0-9a-f]{32}&picture=scene&take=3&paints=\d+&visible=1&active=1&streaming=0&recording=0$/,
  );
  await e("air=true");
  await next("the stream", (r) => r.streaming === "1");
  // OBS hangs while its page lives on: the page must stop vouching for it.
  await e("hung=true");
  await next("no answer", (r) => !r.streaming && !r.recording);
  await e("hung=false");
  await next("an answer again", (r) => r.streaming === "1");
  reports = [];
  await delay(5000);
  ok(reports.length >= 3 && reports.length <= 6, `${reports.length} in 5 s`);

  // A Take that cannot load keeps the old picture, and says so.
  shows = { simple: { revision: 4, layout: { zones: "x" }, fadeMs: 0 } };
  say();
  await delay(300);
  await next("the old Take", (r) => r.picture === "scene" && r.take === "3");

  // The painter hangs. The event stream still reports, with nothing painted.
  await e("stuck=true");
  await delay(1500);
  await next("no paint", (r) => r.paints === "0");
  await e("stuck=false");
  await go("?live=simple");
  shows = { simple: { revision: 5, layout: simple, fadeMs: 0 } };
  say();
  await next("a new page", (r) => r.picture === "scene" && r.take === "5");
  // The data stops. The painter still reports.
  sending = false;
  await next("no data", (r) => r.picture === "nodata" && +r.paints > 0);
  sending = true;
  await next("data again", (r) => r.picture === "scene");
  // Another scene: said at once, not up to a second later.
  for (const on of [false, true, false]) {
    reports = [];
    await e(`tell("Active",${on})`);
    await delay(150);
    ok(reports.some((r) => r.line.includes(`active=${+on}`)));
  }

  await go("?preset=simple&test=1");
  await next("the test pattern", (r) => r.picture === "test");
  await go("?layout=missing");
  await next("a layout fault", (r) => r.picture === "error");
  await call("Page.removeScriptToEvaluateOnNewDocument", { identifier });
  asked = [];
  await go("?live=simple");
  await next("a browser tab", (r) => r.picture === "scene" && !r.streaming);
  same(asked[0].get("host"), "browser");
  // A rehearsal has no desk to tell.
  await go("?preset=simple&demo=1");
  await delay(300);
  reports = [];
  await delay(1500);
  same(reports, []);
  console.log(`${checks} checks passed`);
} finally {
  clearInterval(tick);
  edge?.close();
  for (const res of streams) res.destroy();
  server.close();
}
