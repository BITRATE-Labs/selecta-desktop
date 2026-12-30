// The Visuals button in the real title bar, in every state, with a fake
// desk and headless Edge. The words come from visuals-status.json, which the
// desk's own tests check too. Run `npm run build` first.
// Usage: node Tests/visuals-view.mjs [png folder]
import console from "node:console";
import process from "node:process";
import { Buffer } from "node:buffer";
import { URL } from "node:url";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { viewFixture, viewport } from "./view-fixture.mjs";
import { visualsName, visualsWord } from "../src/visuals-text.ts";
import { mock } from "./fake-desk.mjs";
const cases = JSON.parse(
  readFileSync(new URL("./visuals-status.json", import.meta.url), "utf8"),
);
const suite = viewFixture("visuals", process.argv[2]);
const server = await suite.serve();
let edge;
let checks = 0;
const same = (...args) => (checks++, assert.deepEqual(...args));
try {
  edge = await suite.open();
  const { call, evaluate: e, shot } = edge.page;
  await call("Page.enable");
  await call("Page.addScriptToEvaluateOnNewDocument", { source: mock });
  const size = (width, height = 800) => viewport(call, width, height);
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
      `(${button}?.getAttribute("aria-description")??${button}?.getAttribute("aria-label"))===${JSON.stringify(visualsName(cases[name]))}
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
    writeFileSync(
      join(suite.shots, name + ".png"),
      Buffer.from(data, "base64"),
    );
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
        [
          cases[name].state === "ready" ? "" : visualsWord[cases[name].state],
          false,
          [],
          false,
        ],
        `${name} at ${width}`,
      );
      await bar(`visuals-${width}-${name}`, width);
    }
  }
  // Every word fits, whatever the size.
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
    for (const name of ["on-air", "in-obs", "other-scene", "no-page-live"]) {
      await show(name);
      await delay(60);
      const seen = await look();
      same(
        [seen.clipped, seen.overlaps, seen.wide],
        [false, [], false],
        `${name} at ${width}${query}`,
      );
    }
    await bar(`visuals-wide-${width}${query.replace("&text=", "-")}`, width);
  }

  // A fault opens the OBS panel on its reason. A well one opens the switcher.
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
  same(
    await e(
      `[${button}.ariaExpanded,${button}.ariaLabel,document.querySelector(".vjBar").firstElementChild.dataset.agent]`,
    ),
    ["true", "Back to decks", "visuals.close"],
  );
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
  same(await e(`${button}.ariaExpanded`), "false");
  await open("");
  await show("on-air");
  await e(`${button}.click()`);
  await until(`!!document.querySelector(".vjDesk")`);
  same(await e(`!!${note}`), false);

  // The OBS panel shows one state, and only what that state needs.
  const panel = `document.querySelector("[data-id=obs-connect]")`;
  const toggle = `document.querySelector("[data-agent='visuals.obs']").click()`;
  await show("in-obs");
  await e(toggle);
  await until(`!!${panel}`);
  const link = async (state, more = {}) => {
    const obs = {
      state,
      collection: null,
      port: 4455,
      typed: false,
      added: [],
    };
    await e(
      `void(window.obs=${JSON.stringify({ ...obs, trouble: null, ...more })})`,
    );
    const words = {
      connected: "In OBS",
      waiting: "Waiting for OBS",
      password: "Wrong password",
      disabled: "Turn on the WebSocket server in OBS",
      missing: "OBS not found",
    };
    await until(
      `[...${panel}?.querySelectorAll("strong")??[]].some(x=>x.textContent.trim()===${JSON.stringify(words[state])})`,
    );
  };
  const controls = () =>
    e(`(()=>{const p=${panel};return {
      fields:[...p.querySelectorAll("input")].map(i=>i.name),
      buttons:[...p.querySelectorAll("button")].map(b=>b.textContent),
      alert:p.querySelector("[role=alert]")?.textContent??null}})()`);
  const picture = async (name) => {
    await delay(200);
    await shot("obs-" + name);
  };
  const nothing = { fields: [], buttons: [], alert: null };
  const ask = {
    ...nothing,
    fields: ["port", "password"],
    buttons: ["Connect"],
  };
  // OBS's own settings are used, so nothing is asked.
  await link("waiting");
  same(await controls(), nothing);
  await picture("waiting");
  await link("disabled");
  same(await controls(), nothing);
  await picture("setting-off");
  await link("password");
  same(await controls(), ask);
  await picture("refused-password");
  // No such settings: a portable OBS, or none.
  await link("missing");
  same(await controls(), ask);
  await picture("never-used");
  // Settings that can't be read must not leave the DJ without a way in.
  await link("waiting", { trouble: "Cannot read" });
  await until(`!!${panel}.querySelector("[role=alert]")`);
  same(await controls(), { ...ask, alert: "Cannot read" });
  await picture("unreadable-settings");
  await link("missing");
  // One press sends what was typed, and shows the answer at once.
  await e(`{const i=${panel}.querySelector("[name=password]");i.value="demo";
    window.obs={...window.obs,state:"waiting",typed:true};
    ${panel}.querySelector("form button").click()}`);
  await until(
    `${panel}.querySelector("strong").textContent==="Waiting for OBS"`,
  );
  same(await e("window.obsAsked.at(-1)"), {
    cmd: "obs_control",
    action: "connect",
    port: 4455,
    password: "demo",
  });
  // A password that is there never looks like an empty field.
  same(await controls(), { ...nothing, buttons: ["Change"] });
  same(await e(`${panel}.textContent.includes("Password entered")`), true);
  await picture("password-entered");
  await link("connected", { collection: "Rehearsal" });
  same(await controls(), {
    ...nothing,
    buttons: ["Add to OBS", "Sound only"],
  });
  same(await e(`${panel}.querySelectorAll(".primary").length`), 1);
  // Once it is there, the button repairs, and is not the bright one.
  await link("connected", { collection: "Rehearsal", added: ["simple"] });
  await until(`${panel}.textContent.includes("Repair")`);
  same((await controls()).buttons, ["Repair", "Sound only"]);
  same(await e(`${panel}.querySelectorAll(".primary").length`), 0);
  await picture("connected");
  // Reads that fail change nothing. Coming back shows the state at once.
  await e("window.obsFails=true");
  await delay(3000);
  same((await controls()).fields, []);
  same(
    await e(`(async()=>{
      const page=(p)=>document.querySelector("[data-agent='visuals."+p+"']").click();
      const frame=()=>new Promise(requestAnimationFrame);
      const seen=[];
      for(let n=0;n<5;n++){
        page("obs"); await frame();
        page("obs"); await frame();
        seen.push(${panel}?.querySelector("strong").textContent.trim());
      }
      return [...new Set(seen)]})()`),
    ["Connected"],
  );
  // The live picture stays behind the panel, which nothing cuts off.
  same(
    await e(`(()=>{const b=${panel}.parentElement,r=b.getBoundingClientRect();
      return [!!document.querySelector(".vjSwitch:not(.vjHidden) .vjFrame"),
        r.width<innerWidth/3&&r.right<=innerWidth&&r.bottom<=innerHeight,
        b.scrollWidth<=b.clientWidth]})()`),
    [true, true, true],
  );
  // Escape puts away the panel first, then Visuals.
  const escape = `document.querySelector(".vjDesk").dispatchEvent(
    new KeyboardEvent("keydown",{key:"Escape",bubbles:true}))`;
  await e(escape);
  await until(`!${panel}&&!document.querySelector(".vjDesk.vjHidden")`);
  await e(escape);
  await until(`!!document.querySelector(".vjDesk.vjHidden")`);
  await e(`void(window.obsFails=false)`);
  // Settings on a 4K screen at 175 %: beside the menu, in lines one can read.
  await size(2194, 1234);
  await open("");
  await e(`window.dispatchEvent(
    new KeyboardEvent("keydown",{key:",",ctrlKey:true,bubbles:true}))`);
  await until(`!!document.querySelector(".settingsBody .settingRow")`);
  same(
    await e(`(()=>{const at=x=>document.querySelector(x).getBoundingClientRect();
      const row=at(".settingsBody .settingRow");
      return [row.left-at(".settingsPage nav").right<60,row.width<800]})()`),
    [true, true],
  );
  same(
    edge.logs.filter((l) => /Exception|TypeError/.test(l)),
    [],
  );
  console.log(`${checks} checks passed, pictures in ${suite.shots}`);
} finally {
  edge?.close();
  server.close();
}
