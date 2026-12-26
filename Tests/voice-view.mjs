// The title bar with voice chat, in a mock room, at common widths. Nothing may
// push the window buttons out or cover another, also while the Visuals button
// says its longest word, or shows its sign. Build first: npm run build.
// Run: node Tests/voice-view.mjs   Screenshots go to work/shots.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { browser, serve } from "../web/cdp.mjs";
import { mock } from "./fake-desk.mjs";
const shots = resolve("work/shots");
mkdirSync(shots, { recursive: true });
const server = await serve(resolve("dist"));
const edge = await browser(
  join(mkdtempSync(join(tmpdir(), "selecta-voice-")), "profile"),
  shots,
  [
    "--mute-audio",
    "--use-fake-device-for-media-stream",
    "--use-fake-ui-for-media-stream",
  ],
);
let failed = 0;
try {
  const { call, evaluate, shot } = edge.page;
  await call("Page.enable");
  await call("Page.addScriptToEvaluateOnNewDocument", {
    source:
      mock +
      `
window.labInput=true;
const real=window.__TAURI_INTERNALS__.invoke;
window.__TAURI_INTERNALS__.invoke=async(cmd,a)=>a?.req?.cmd==="sharing"&&a.req.action==="voice"
  ?{room:1,me:"dj-1",peers:["dj-2"],signals:[["dj-2",{kind:"hello",session:"a".repeat(32)}]]}
  :a?.req?.cmd==="binding"?{session:{target:"",source:"",ticket:1,listening:false},ports:[],bindings:{},factory:{},flx:[]}
  :a?.req?.cmd==="updates"&&ask.has("update")?{policy:"notify",pending:true,update:{build:{app:"0.8.1",network:{major:1,minor:1}}}}
  :a?.req?.cmd==="obs_control"&&a.req.action==="captures"?[]:real(cmd,a);
localStorage.setItem("selecta-voice",JSON.stringify({ready:true,mode:ask.get("mode")??"push",output:{id:"x",label:"x"}}));
if(!ask.has("solo"))joinRoom();
if(snap.room.group)for(const p of snap.room.group.people)p.build.network.minor=12;
if(snap.room.group)snap.room.group.network.minor=12;
const some=snap.room.group?.people[1];
if(some)for(let i=3;i<=+(ask.get("djs")??2);i++)snap.room.group.people.push({...some,role:"dj-"+i,name:"DJ "+i});
if(ask.has("visuals"))window.visuals={state:"not-showing",kind:"hidden",serious:false,text:"Hidden in OBS",do:"Show the source"};
if(ask.has("recording")){snap.record=[48000*60,true,true,false,0];snap.recordings.automatic=false;snap.obs={connected:true,missed:0};}
`,
  });
  const over = () =>
    evaluate(`(()=>{const w=document.querySelector("header .windowTools");
      return Math.round(w.getBoundingClientRect().right-innerWidth)})()`);
  const both = ["", "&recording"];
  const update = "&recording&update";
  for (const [width, height, states] of [
    [1920, 1080, [...both, update, "&recording&text=150"]],
    [1600, 900, both],
    [1440, 900, both],
    [1366, 768, [...both, update]],
    [1100, 720, both],
    [930, 600, both],
    // 3840 x 2160 at 175%, and 1920 x 1080 at 125%.
    [2194, 1234, ["&recording&text=125", "&recording&text=150"]],
    [
      1536,
      864,
      [115, 125, 150].map((n) => "&recording&text=" + n).concat(update),
    ],
    [1280, 720, [update]],
  ])
    for (const state of states) {
      await call("Emulation.setDeviceMetricsOverride", {
        width,
        height,
        deviceScaleFactor: 1,
        mobile: false,
      });
      await call("Page.navigate", {
        url: `http://127.0.0.1:${server.address().port}/index.html?flx&visuals&djs=6${state}`,
      });
      await delay(1800);
      const row = { width, state };
      row.idle = await over();
      await evaluate(`(async()=>{
        const out=(await navigator.mediaDevices.enumerateDevices()).find(d=>d.kind==="audiooutput"&&d.deviceId&&d.deviceId!=="default"&&d.deviceId!=="communications");
        document.querySelector('[data-id="voice-join"]').click();
      })()`);
      await delay(700);
      // The stored headphones are not there, so the sheet asks again.
      await evaluate(`(()=>{const s=document.querySelector('[data-id="voice-output"]');
        if(!s)return;
        const o=[...s.options].reverse().find(o=>o.value&&o.value!=="x");
        Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,"value").set.call(s,o.value);
        s.dispatchEvent(new Event("change",{bubbles:true}));
        setTimeout(()=>document.querySelector('[data-id="voice-confirm"]').click(),200)})()`);
      await delay(1200);
      row.inVoice = await evaluate(`!!document.querySelector(".voiceBar")`);
      row.call = await over();
      row.shown = await evaluate(
        `[...document.querySelectorAll(".voiceBar>button")].filter(b=>b.offsetWidth).map(b=>b.dataset.id.slice(6)).join()`,
      );
      await shot(`voice-bar-${width}${state.replace(/[&=]/g, "-")}`);
      row.covered = await evaluate(`(()=>{
        const boxes=[...document.querySelectorAll("header :is(button,select)")].filter(x=>x.offsetWidth&&getComputedStyle(x).visibility!=="hidden"&&!x.closest("[popover]"))
          .map(x=>[x.dataset.id??x.ariaLabel??x.innerText,x.getBoundingClientRect()]).sort((a,b)=>a[1].left-b[1].left);
        return boxes.filter(([,r],i)=>i&&r.left<boxes[i-1][1].right-1).map(([id])=>id).join()})()`);
      row.word = await evaluate(
        `!!document.querySelector(".visualsWord svg")?.getBoundingClientRect().width`,
      );
      if (
        !row.inVoice ||
        row.call > 0 ||
        row.idle > 0 ||
        row.covered ||
        !row.word
      )
        failed++;
      console.log(JSON.stringify(row));
    }

  // A dialog that closes under a held Talk button lets go of it.
  const go = async (query) => {
    await call("Page.navigate", {
      url: `http://127.0.0.1:${server.address().port}/index.html?flx${query}`,
    });
    await delay(1800);
  };
  const click = (id) =>
    evaluate(`document.querySelector('[data-id="${id}"]').click()`);
  const until = async (what, expression, ms = 5000) => {
    for (const end = Date.now() + ms; !(await evaluate(expression));)
      if (Date.now() > end) throw Error(what);
      else await delay(50);
  };
  await call("Emulation.setDeviceMetricsOverride", {
    width: 1440,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await go("&djs=2");
  await click("voice-join");
  const outputs = `[...document.querySelector('[data-id="voice-output"]')?.options??[]].filter(o=>o.value&&o.value!=="x")`;
  await until("no outputs", outputs + ".length>0");
  const label = await evaluate(`(()=>{const o=${outputs}.at(-1),s=o.parentNode;
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,"value").set.call(s,o.value);
    s.dispatchEvent(new Event("change",{bubbles:true}));return o.textContent})()`);
  await delay(200);
  await click("voice-confirm");
  await until("not in voice", `!!document.querySelector(".voiceBar")`);
  await click("room");
  const talk = `document.querySelector('.voicePanel [data-id="voice-talk"]')`;
  await until("no Talk in the dialog", `!!${talk}`);
  const at =
    await evaluate(`(()=>{const b=${talk};b.scrollIntoView({block:"center"});
    const r=b.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
  const mouse = (type) =>
    call("Input.dispatchMouseEvent", {
      type,
      ...at,
      button: "left",
      clickCount: 1,
    });
  const live = `!!document.querySelector('.voiceBar [data-voice-self][data-speaking]')`;
  await mouse("mousePressed");
  await until("Talk did not open", live);
  for (const type of ["keyDown", "keyUp"])
    await call("Input.dispatchKeyEvent", {
      type,
      key: "Escape",
      code: "Escape",
      windowsVirtualKeyCode: 27,
    });
  await until("the dialog stayed", `!${talk}`);
  await delay(900);
  assert.equal(await evaluate(live), false, "Talk stayed open without a hand");
  await mouse("mouseReleased");

  // The deck keys still play while the Talk key is down.
  const press = (type, code, key = code) =>
    call("Input.dispatchKeyEvent", {
      type,
      code,
      key,
      windowsVirtualKeyCode:
        code === "F8" ? 119 : key.toUpperCase().charCodeAt(),
    });
  await evaluate("void (sent.length=0)");
  await press("keyDown", "F8");
  await press("keyDown", "KeyA", "a");
  await until(
    "Talk stopped the deck keys",
    `sent.some(r=>r.change.op==="play")`,
  );
  await press("keyUp", "KeyA", "a");
  await press("keyUp", "F8");

  // MIDI Learn covers the title bar and the footer. The strip takes over.
  await evaluate(`Object.assign(snap,{controller_aside:true,health:[{kind:"sound-drop",serious:true,
    text:"Sound may be cutting out",do:"Close other programs",since:Date.now(),reading:["Sound load","120%"]}]});snap.token++`);
  await click("map-decks");
  const strip = (id) =>
    `document.querySelector('.liveStrip [data-id="${id}"]')`;
  await until("no mute while mapping", `!!${strip("live-mute-voice")}`);
  assert.equal(
    await evaluate(`${strip("live-trouble")}.innerText.trim()`),
    "Sound may be cutting out. Close other programs.",
  );
  for (const [width, height] of [
    [1366, 768],
    [1440, 900],
  ]) {
    await call("Emulation.setDeviceMetricsOverride", {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await delay(300);
    for (const id of ["live-mute-voice", "live-trouble"])
      assert.ok(
        await evaluate(`(()=>{const r=${strip(id)}.getBoundingClientRect(),
          x=r.left+20,y=r.top+r.height/2;return r.bottom<=innerHeight&&r.right<=innerWidth&&
          !!document.elementFromPoint(x,y)?.closest('[data-id="${id}"]')})()`),
        `${id} is covered at ${width}`,
      );
    await shot("voice-mapping-" + width);
  }
  await click("live-mute-voice");
  await until("not muted", `!${strip("live-mute-voice")}`);
  await click("learn-done");
  await evaluate(
    "Object.assign(snap,{controller_aside:false,health:[]});snap.token++",
  );
  await until("mapping stayed open", `!document.querySelector(".mapDesk")`);

  // The main mix moves to the headphones friends are heard on.
  await evaluate(
    `snap.audio.choice.main=${JSON.stringify(label)};snap.token++`,
  );
  await until(
    "no crowd warning",
    `document.querySelector(".voiceMenu").textContent.includes("The crowd would hear")`,
  );
  await click("voice-settings");
  await until(
    "no way on",
    `!!document.querySelector('[data-id="voice-crowd"]')`,
  );
  await shot("voice-8-crowd-1440");
  await click("voice-crowd");
  await until(
    "still silent",
    `!document.querySelector('[data-id="voice-crowd"]')`,
  );

  // The audience mic's meter moves though the desk is not drawn again.
  await go("&solo");
  await evaluate(`Object.assign(snap.audio,{mic_open:true,mic_peak:.01,microphones:["Studio mic"]});
    snap.audio.choice.microphone="Studio mic";snap.token++`);
  await until("no mic", `!!document.querySelector('[data-id="mic-options"]')`);
  await click("mic-options");
  const meter = (n) =>
    `document.querySelector(".micMeter")?.getAttribute("aria-valuenow")==="${n}"`;
  await until("no meter", meter(33));
  await evaluate("snap.audio.mic_peak=.1");
  await until("the meter stands still", meter(67));
  await shot("mic-meter-1440");
  console.log(
    "held Talk, deck keys, mapping strip, crowd warning and mic meter passed",
  );
} finally {
  edge.close();
  server.close();
}
assert.equal(failed, 0, "the title bar overflows or voice did not start");
process.exit(0);
