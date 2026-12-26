// The Visuals button in the real title bar, in every state, with a fake
// desk and headless Edge. The words come from visuals-status.json, which the
// desk's own tests check too. Run `npm run build` first.
// Usage: node Tests/visuals-view.mjs [png folder]
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { browser, serve } from "../web/cdp.mjs";
import { visualsName, visualsWord } from "../src/visuals-text.ts";
import { mock } from "./fake-desk.mjs";
const cases = JSON.parse(
  readFileSync(new URL("./visuals-status.json", import.meta.url), "utf8"),
);
const temp = mkdtempSync(join(tmpdir(), "selecta-visuals-"));
const shots = resolve(process.argv[2] ?? temp);
mkdirSync(shots, { recursive: true });
const server = await serve(resolve("dist"));
let edge;
let checks = 0;
const same = (...args) => (checks++, assert.deepEqual(...args));
try {
  edge = await browser(join(temp, "profile"), shots, [
    "--mute-audio",
    "--disable-gpu",
  ]);
  const { call, evaluate: e, shot } = edge.page;
  await call("Page.enable");
  await call("Page.addScriptToEvaluateOnNewDocument", { source: mock });
  const size = (width, height = 800) =>
    call("Emulation.setDeviceMetricsOverride", {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: false,
    });
  const until = async (test) => {
    for (let n = 0; n < 200; n++) {
      if (await e(test)) return;
      await delay(40);
    }
    await shot("visuals-timeout");
    throw Error("Timed out: " + test);
  };
  const button = `document.querySelector('[data-id="visuals"]')`;
  const show = async (name) => {
    await e(`void(window.visuals=${JSON.stringify(cases[name])})`);
    await until(
      `${button}?.getAttribute("aria-label")===${JSON.stringify(visualsName(cases[name]))}
        &&${button}.dataset.state===${JSON.stringify(cases[name].state)}
        &&!!document.querySelector(".visualsWord.serious")===${cases[name].serious}`,
    );
  };
  // Only the bar, so every state can be compared at a glance.
  const bar = async (name, width) => {
    const { data } = await call("Page.captureScreenshot", {
      format: "png",
      clip: { x: 0, y: 0, width, height: 44, scale: 1 },
    });
    writeFileSync(join(shots, name + ".png"), Buffer.from(data, "base64"));
  };
  const open = async (query) => {
    await call("Page.navigate", {
      url: `http://127.0.0.1:${server.address().port}/index.html?visuals${query}`,
    });
    await until(`!!document.querySelector(".mixer")&&!!${button}`);
    await e(
      `void(snap.update={},snap.record=[754,0,false,false],snap.recordings.automatic=false,snap.token++)`,
    );
    await until(`!!document.querySelector("[data-id=capture]")`);
  };
  const look = () =>
    e(`(()=>{
      const box=x=>{const r=x.getBoundingClientRect();return [Math.round(r.left),Math.round(r.right)]};
      const head=document.querySelector("header");
      const shown=[...head.querySelectorAll("button,select")].filter(x=>{const r=x.getBoundingClientRect();
        return r.width&&r.height&&getComputedStyle(x).visibility!=="hidden"&&!x.closest("[popover]")});
      const boxes=shown.map(x=>[x.dataset.id??x.getAttribute("aria-label"),...box(x)]).sort((a,b)=>a[1]-b[1]);
      const word=document.querySelector(".visualsWord em"),r=word?.getBoundingClientRect();
      return {boxes,
        overlaps:boxes.filter((b,i)=>i&&b[1]<boxes[i-1][2]-1).map(b=>b[0]),
        wide:head.scrollWidth>head.clientWidth,
        word:word?.textContent??"",
        clipped:!!word&&(word.scrollWidth>Math.ceil(r.width)||r.bottom>head.getBoundingClientRect().bottom||r.top<0)};
    })()`);

  // Every case at the two sizes of the pictures.
  for (const width of [1440, 1100]) {
    await size(width);
    await open("");
    for (const name of Object.keys(cases)) {
      await show(name);
      await delay(60);
      const seen = await look();
      same(
        [seen.word, seen.clipped, seen.overlaps, seen.wide],
        [visualsWord[cases[name].state], false, [], false],
        `${name} at ${width}`,
      );
      await bar(`visuals-${width}-${name}`, width);
    }
  }
  // Once visuals are on, no button moves when the word changes.
  for (const [width, query] of [
    [930, ""],
    [1080, ""],
    [1250, ""],
    [1375, ""],
    [1550, ""],
    [1920, ""],
    [1440, "&text=large"],
    [1100, "&text=largest"],
  ]) {
    await size(width);
    await open(query);
    if (!query) await e("joinRoom()");
    await delay(200);
    let first;
    for (const name of ["on-air", "in-obs", "other-scene", "no-page-live"]) {
      await show(name);
      await delay(60);
      const seen = await look();
      first ??= seen.boxes;
      same(seen.boxes, first, `${name} moved a button at ${width}${query}`);
      same(
        [seen.clipped, seen.overlaps, seen.wide],
        [false, [], false],
        `${name} at ${width}${query}`,
      );
    }
    await bar(`visuals-wide-${width}${query.replace("&text=", "-")}`, width);
  }

  // A fault opens the OBS page on its reason. A well one opens the switcher.
  await size(1440);
  await open("");
  const note = `document.querySelector("[data-id=visuals-note]")`;
  await show("frozen");
  await e(`${button}.click()`);
  await until(`!!${note}`);
  same(
    await e(`${note}.textContent.trim()`),
    "Not showing" +
      "The visuals page in OBS is frozen. Refresh the source in OBS.",
  );
  await delay(300);
  await shot("visuals-panel-frozen");
  const news = `document.querySelector('[data-id="visuals"] [role=status]').textContent`;
  same(await e(news), visualsName(cases.frozen));
  await show("no-data");
  await e(`${note}.querySelector("button").click()`);
  same(await e(`calls.filter(c=>c==="stage").length>1`), true);
  await show("on-air");
  same(await e(news), "Visuals, on air.");
  await shot("visuals-panel-on-air");
  // Hidden may be on purpose. It stays put aside until it changes.
  await show("hidden");
  await e(`${note}.querySelector("button").click()`);
  await until(`${button}.dataset.state==="ready"`);
  await delay(2700);
  same(await e(`${button}.dataset.state`), "ready");
  await shot("visuals-panel-dismissed");
  await show("on-air");
  await show("hidden");
  same(await e(`${button}.dataset.state`), "not-showing");
  await e(`${button}.click()`);
  await until(`!!document.querySelector(".vjDesk.vjHidden")`);
  await open("");
  await show("on-air");
  await e(`${button}.click()`);
  await until(`!!document.querySelector(".vjDesk")`);
  same(await e(`!!${note}`), false);
  same(
    edge.logs.filter((l) => /Exception|TypeError/.test(l)),
    [],
  );
  console.log(`${checks} checks passed, pictures in ${shots}`);
} finally {
  edge?.close();
  server.close();
}
