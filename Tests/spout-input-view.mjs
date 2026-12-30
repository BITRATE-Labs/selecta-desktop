// A synthetic 32-bit sender exercises the built Stage worker in both the
// editor and a separate output. No local Spout device is needed here.
import assert from "node:assert/strict";
import console from "node:console";
import { Buffer } from "node:buffer";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import process from "node:process";
import { setTimeout as delay } from "node:timers/promises";
import { controls } from "../web/cdp.mjs";
import { rig } from "./webcam-rig.mjs";

function sample() {
  const w = 640,
    h = 360;
  const frame = Buffer.alloc(w * h * 4 + 8);
  frame.writeUInt32BE(frame.length - 4);
  frame.writeUInt16BE(w, 4);
  frame.writeUInt16BE(h, 6);
  for (let i = 0; i < w * h; i++) {
    const x = i % w;
    frame.writeUInt32BE(
      0xdc364400 + (x < 200 ? 0 : x < 440 ? 128 : 255),
      8 + 4 * i,
    );
  }
  return frame;
}
let sender;
let live = 0,
  preview = 0;
const frame = sample();
const feed = {
  command({ spoutInput: request, name }) {
    if (request === "connect") sender = name;
    if (request === "stop") sender = undefined;
    if (request === "preview") return { key: "draft" };
    return {
      sources: ["Example scene"],
      name: sender,
      status: sender ? "Receiving" : undefined,
    };
  },
  frame(req, res) {
    if (!sender) return res.writeHead(404).end();
    const draft = req.headers["x-selecta-preview"] === "draft";
    if (draft) preview++;
    else live++;
    res.writeHead(200, { "Content-Type": "application/octet-stream" });
    res.write(frame.subarray(0, 3));
    res.write(frame.subarray(3));
    const t = setInterval(() => {
      if (!sender) return res.end();
      res.write(Buffer.from([0, 0, 0, 1, 0]));
    }, 100);
    res.on("close", () => clearInterval(t));
  },
};
const r = await rig(
  process.argv[2] ?? mkdtempSync(join(tmpdir(), "selecta-spout-")),
  { input: feed },
);
const { page } = r.edge;
const { size, click } = controls(page);
const e = page.evaluate;
const until = async (why, test) => {
  const start = performance.now();
  do {
    if (await test()) return;
    await delay(50);
  } while (performance.now() - start < 16000);
  await page.shot("timeout");
  console.error(
    r.edge.logs.slice(-6),
    r.desk.sent.map((v) => v.spoutInput || v.action || v.cmd).slice(-10),
  );
  throw Error(why);
};
async function press(label) {
  await until("Missing " + label, () =>
    e(`(()=>{
  document.querySelectorAll("[data-probe]").forEach(el=>el.removeAttribute("data-probe"));
  const b=[...document.querySelectorAll(".vjDesk button")].find(b=>b.textContent.trim()===${JSON.stringify(label)}&&!b.disabled&&!b.closest(".vjHidden,[inert]")&&b.getClientRects().length);
  if(!b)return false;
  b.scrollIntoView({block:"nearest"});b.dataset.probe="";return true;
 })()`),
  );
  await click("[data-probe]");
}

const layout = {
  name: "Input",
  size: [1280, 720],
  cornerMark: false,
  zones: [
    {
      id: "field",
      inset: 0,
      content: "blank",
      color: "#204060",
      rect: [0, 0, 1280, 720],
    },
  ],
};
const pixels = () =>
  r.obs.evaluate(`(()=>{
 const c=document.querySelector('canvas');
 if(!c||!c.width)return [];
 const ctx=c.getContext('2d');
 return [.125,.5,.875].map(x=>[...ctx.getImageData(c.width*x,c.height*.5,1,1).data]);
})()`);
try {
  r.desk.shows.simple = { layout, revision: 1, fadeMs: 0 };
  await r.obs.call("Page.navigate", { url: r.stage + "?live=simple&clear=1" });
  await size(1500, 932);
  await page.call("Page.bringToFront");
  await page.call("Page.navigate", { url: r.origin + "/index.html" });
  await until("window", () =>
    e(`!!document.querySelector('[data-agent="visuals.open"]')`),
  );
  await click('[data-agent="visuals.open"]');
  await until("visuals", () =>
    e(`!!document.querySelector('[data-agent="visuals.layout"]')`),
  );
  await click('[data-agent="visuals.layout"]');
  await press("Spout");
  await until("Spout input list", () =>
    e(
      `document.querySelector('[aria-label="Spout sender"]')?.value==="Example scene"`,
    ),
  );
  await e(
    `[...document.querySelectorAll(".vjDesk button")].find(b=>b.textContent.trim()==="Connect")?.click()`,
  );
  await delay(200);
  assert.equal(sender, undefined);
  await press("Connect");
  await until("preview frame", () => preview > 0);
  assert.equal(sender, "Example scene");
  assert.equal(live, 0);
  assert.equal(r.desk.shows.simple.revision, 1);
  await page.shot("preview");
  await e(
    `[...document.querySelectorAll(".vjDesk button")].find(b=>b.textContent.trim()==="Take & show Spout")?.click()`,
  );
  await delay(200);
  assert.equal(live, 0);
  assert.equal(r.desk.shows.simple.revision, 1);
  await press("Take & show Spout");
  await until("manual Take", () => r.desk.shows.simple.revision > 1);
  await until("output subscribed", () => live > 0);
  await until("composite", async () => (await pixels())[2]?.[0] === 220);
  const [a, b, c] = await pixels();
  assert.deepEqual(a, [32, 64, 96, 255]);
  assert.ok(
    b[0] >= 125 && b[0] <= 127 && b[1] >= 58 && b[1] <= 60 && b[2] === 82,
  );
  assert.deepEqual(c, [220, 54, 68, 255]);
  await r.obs.shot("composite");
  const taken = r.desk.shows.simple.layout.zones.find(
    (z) => z.content === "spout",
  );
  assert.ok(taken && !JSON.stringify(taken).includes(sender));
  r.desk.shows.simple = {
    revision: 3,
    layout: { ...layout, zones: [taken] },
    fadeMs: 0,
  };
  await until("alpha", async () => (await pixels())[0]?.[3] === 0);
  assert.deepEqual(
    (await pixels()).map((px) => px[3]),
    [0, 128, 255],
  );
  await press("Disconnect");
  await until("cleared output", async () => (await pixels())[2]?.[3] === 0);
  assert.equal(sender, undefined);
  console.log(
    "Spout input passed Preview, Take, color, alpha, and disconnect.",
  );
} finally {
  r.close();
}
