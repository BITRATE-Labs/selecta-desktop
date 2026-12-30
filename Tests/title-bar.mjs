// The title bar in every mix of states, at every width and text size, with a
// fake desk and headless Edge. The three window buttons are always whole and on
// top, also over panels and dialogs, and the cog for Settings stands beside
// them. No two controls touch, nothing is half cut, and what must never go away
// is there. The smallest window has whole decks and a whole footer.
// Build first: npx vite build.
// Run: node Tests/title-bar.mjs [png folder]   With one, only the pictures.
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import console from "node:console";
import { performance } from "node:perf_hooks";
import process from "node:process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { browser, serve } from "../web/cdp.mjs";
import { mock } from "./fake-desk.mjs";
const temp = mkdtempSync(join(tmpdir(), "selecta-title-bar-"));
const shots = process.argv[2] && resolve(process.argv[2]);
if (shots) mkdirSync(shots, { recursive: true });
const server = await serve(resolve("dist"));
let edge;
// The smallest window, and 80 to 225 the text sizes.
const [least, low] = readFileSync("src-tauri/src/startup_window.rs", "utf8")
  .match(/if resize_lab \{[^}]+\} else \{\s*\((\d+)\., (\d+)\.\)/)
  .slice(1)
  .map(Number);
const widths = [least, 930, 1100, 1360, 1600, 1920, 2560, 3840];
const texts = [80, 90, 100, 115, 125, 150, 175, 200, 225];
const orbit = JSON.parse(readFileSync("src/stage-orbit.json", "utf8"));
Object.assign(
  orbit.zones.find((z) => z.id === "laptop"),
  { content: "window" },
);
const states = `
window.labInput=true;
const real=window.__TAURI_INTERNALS__.invoke;
window.__TAURI_INTERNALS__.invoke=async(cmd,a)=>a?.req?.cmd==="sharing"&&a.req.action==="voice"
  ?{room:1,me:"dj-1",peers:["dj-2"],signals:[["dj-2",{kind:"hello",session:"a".repeat(32)}]]}
  :a?.req?.cmd==="updates"&&ask.get("update")?{policy:"notify",pending:ask.get("update")==="restart",update:{build:{app:"0.10.12",network:{major:1,minor:1}}}}
  :a?.req?.cmd==="visuals"&&ask.has("share")?{media:[],layouts:{},shows:{orbit:{revision:1,layout:${JSON.stringify(orbit)}}}}
  :a?.req?.cmd==="binding"?{session:{target:"",source:"",ticket:1,listening:false},ports:[],bindings:{},factory:{},flx:[]}
  :real(cmd,a);
localStorage.setItem("selecta-desktop.auto-record","0");
localStorage.setItem("selecta-update-ask","off");
localStorage.setItem("selecta-voice-devices",JSON.stringify({ready:true,output:{id:"x",label:"x"}}));
localStorage.setItem("selecta.text.v1","100");
snap.recordings.automatic=false;
// What the snapshot can change without another page.
window.put=(room,record)=>{
  if(!room)snap.room={...snap.room,role:"solo",online:false,group:undefined};
  else {
    joinRoom();
    const g=snap.room.group;
    g.network.minor=12;
    for(const p of g.people)p.build.network.minor=12;
    if(room==="full"){
      for(let i=3;i<=6;i++)g.people.push({...g.people[1],role:"dj-"+i,name:"DJ "+i});
      g.people.push({...g.people[1],role:"guest-1",name:"A listener with a long name",access:"listener",live:true});
      g.requests=["guest-1"];
      g.timing={...g.timing,hosted:false,leader:"dj-2",proposal:{from:"dj-2",target:"dj-1",step:"offered"}};
      g.settings.reactions=true;
    }
    g.settings.requests=true;g.settings.listed="Listed";g.settings.listing="Friday night";
  }
  snap.record=record?[48000*3754,true,true,false,0]:null;
  snap.agent_enabled=room==="full";
  snap.token++;
};
const name=(x)=>x.dataset.id??x.getAttribute("aria-label")??x.className??x.innerText;
const touching=(boxes)=>{
  const bad=[];
  for(let i=0;i<boxes.length;i++)for(let j=i+1;j<boxes.length;j++){
    const [a,r]=boxes[i],[b,q]=boxes[j];
    if(!a.contains(b)&&!b.contains(a)&&Math.min(r.right,q.right)-Math.max(r.left,q.left)>1&&Math.min(r.bottom,q.bottom)-Math.max(r.top,q.top)>1)bad.push(name(a)+" is on "+name(b));
  }
  return bad;
};
// The decks, the mixer and the footer in the smallest window.
window.whole=()=>{
  const bad=[];
  for(const part of document.querySelectorAll(".deck,.mixer,footer")){
    const panel=part.closest(".workspaceBody");
    const top=panel?.scrollTop;
    if(panel) part.scrollIntoView({block:"nearest",behavior:"instant"});
    const p=part.getBoundingClientRect();
    const bounds=panel?.getBoundingClientRect();
    if(p.bottom>(bounds?.bottom??innerHeight)+1 || p.top<(bounds?.top??0)-1)
      bad.push(part.className+" cannot fit between the header and footer");
    const boxes=[...part.querySelectorAll("button,footer>span.state,select:not(.moreBanks *),.deckNo,.tempo,.distance")].map((x)=>[x,x.getBoundingClientRect()]).filter(([x,r])=>r.width&&r.height&&!x.closest("[popover]"));
    for(const [x,r] of boxes)if(r.left<p.left-1||r.right>p.right+1||r.top<p.top-1||r.bottom>p.bottom+1)bad.push(name(x)+" is cut");
    bad.push(...touching(boxes));
    if(panel) panel.scrollTop=top;
  }
  for(const x of document.querySelectorAll(".trackInfo h2"))if(x.clientWidth<40)bad.push("a title has no room");
  return bad;
};
// Every fault of the bar as it stands, in words.
window.look=(must)=>{
  const bad=[],learn=document.querySelector(".mapTitle"),head=learn??document.querySelector("header"),bar=head.getBoundingClientRect();
  const tools=[...([...document.querySelectorAll("dialog:modal .windowTools")].at(-1)??document.querySelector(".windowTools"))?.children??[]];
  const cog=!learn&&!document.querySelector("dialog:modal");
  if(tools.map((b)=>b.dataset.id).join()!==(cog?"title-settings,":"")+"window-minimize,window-maximize,window-close")bad.push("no window buttons");
  for(const b of tools){
    const r=b.getBoundingClientRect();
    if(r.left<0||r.right>innerWidth+.01||r.top<0||r.bottom>bar.bottom+.01||r.width<30||r.height<20)bad.push(name(b)+" is cut");
    for(const [x,y] of [[r.left+2,r.top+2],[r.left+r.width/2,r.top+r.height/2],[r.right-2,r.bottom-2]])
      if(document.elementFromPoint(x,y)?.closest("button")!==b)bad.push(name(b)+" is covered");
  }
  const corner=tools[0]?.parentNode.getBoundingClientRect();
  for(const x of document.querySelectorAll(":is(dialog[open],.preferences) :is(button,select,input)")){
    const r=x.getBoundingClientRect();
    if(!x.closest(".windowTools")&&r.width&&r.right>corner.left&&r.left<innerWidth&&r.top<corner.bottom&&r.bottom>0)bad.push(name(x)+" is under the window buttons");
  }
  const shown=(x)=>{const r=x.getBoundingClientRect();
    return r.width&&r.height&&getComputedStyle(x).visibility!=="hidden"&&!x.closest("[popover],.windowTools,.sr,.voiceInvite")};
  const invite=head.querySelector(".voiceInvite");
  if(invite){
    const r=invite.getBoundingClientRect();
    if (r.left<0||r.right>innerWidth+1||r.bottom>innerHeight+1) bad.push("Voice invitation outside viewport");
    for (const b of invite.querySelectorAll("button")) {
      const box=b.getBoundingClientRect();
      if (box.left<r.left-1||box.right>r.right+1||box.bottom>r.bottom+1||box.top<r.top-1) bad.push("Voice invitation action is cut");
    }
  }
  const all=[...head.querySelectorAll("button,select,[role=timer],.brand strong,.recordModes small,.playRequest,.visualsWord,.badge")].filter(shown);
  if(!learn&&!all.some(x=>x.matches(".brand strong")&&x.innerText.startsWith("Selecta")))bad.push("Selecta is hidden");
  const brand=head.querySelector(".brand");
  if(brand&&shown(brand)){
    const tail=[...brand.children].filter(shown).at(-1);
    if(tail&&brand.getBoundingClientRect().right-tail.getBoundingClientRect().right<7.9)bad.push("Missing end padding on the Selecta mark");
  }
  const end=tools[0]?.getBoundingClientRect().left??0;
  const boxes=all.map((x)=>[x,x.getBoundingClientRect()]);
  const search=head.querySelector(".captionLookup .deskSearch");
  if(search&&shown(search)){
    const space=search.parentElement.getBoundingClientRect(),field=search.getBoundingClientRect();
    if(space.width>350&&parseFloat(getComputedStyle(search.parentElement).fontSize)<18){
      if(field.width<160||!shown(search.querySelector("span")))bad.push("Search stays compact with space to spare");
      if(Math.abs(field.left+field.width/2-space.left-space.width/2)>2)bad.push("Search is off center");
    }
  }
  for(const [x,r] of boxes){
    if(r.left<-.5||r.right>end+.5||r.top<bar.top-.5||r.bottom>bar.bottom+.5)bad.push(name(x)+" is cut");
    if(x.matches("button")&&!x.querySelector("[data-hint-clip]")&&x.scrollWidth>x.clientWidth+1)bad.push(name(x)+" is half cut");
  }
  bad.push(...touching(boxes));
  for(const q of must)if(!all.some((x)=>x.matches(q)))bad.push(q+" is gone");
  return bad;
};
const frame=()=>new Promise((r)=>requestAnimationFrame(()=>requestAnimationFrame(()=>setTimeout(r))));
window.sweep=async(must,texts)=>{
  const root=document.documentElement,rows=[];
  for(const pct of texts){
    root.style.setProperty("--text-scale",pct/100);
    root.dataset.text=pct>160?"largest":pct>130?"large":pct>105?"medium":"normal";
    await frame();
    rows.push([pct,look(must),document.querySelector("header").dataset.without??""]);
  }
  return rows;
};
`;
let looks = 0;
const faults = new Map();
try {
  edge = await browser(join(temp, "profile"), shots ?? temp, [
    "--mute-audio",
    "--use-fake-device-for-media-stream",
    "--use-fake-ui-for-media-stream",
  ]);
  const { call, evaluate: e } = edge.page;
  await call("Page.enable");
  await call("Page.addScriptToEvaluateOnNewDocument", {
    source: mock + states,
  });
  const size = (width, height = 700) =>
    call("Emulation.setDeviceMetricsOverride", {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: false,
    });
  const until = async (test) => {
    for (const end = Date.now() + 60000; !(await e(test)); await delay(40))
      if (Date.now() > end) throw Error("Timed out: " + test);
  };
  const click = (id) =>
    e(`document.querySelector('[data-id="${id}"]').click()`);
  const open = async ({ visuals, share, update, voice, noMic }) => {
    await size(1920);
    await call("Page.navigate", {
      url: `http://127.0.0.1:${server.address().port}/index.html?flx${visuals ? "&visuals" : ""}${share ? "&share" : ""}&update=${update}`,
    });
    await until(`!!document.querySelector(".mixer")`);
    await e(`document.querySelector('[data-id="toolbar-practice"]')?.click()`);
    if (visuals) {
      await e(
        `void(window.visuals={state:"not-showing",kind:"hidden",serious:true,text:"Hidden in OBS",do:"Show the source"})`,
      );
      // Next, Take and Auto are there once Visuals has been open.
      await until(`!!document.querySelector('[data-id="visuals"]')`);
      await click("visuals");
      await until(`!!document.querySelector(".vjDesk")`);
      await click("visuals");
      await until(`!!document.querySelector(".vjQuick")`);
      assert.ok(
        await e(
          `["Next visual", "Next clip"].includes(document.querySelector('.vjQuick [data-agent="visuals.next"]').textContent.trim())`,
        ),
      );
      if (share) await until(`!!document.querySelector(".vjStopWindow")`);
      await until(`!!document.querySelector(".visualsWord.trouble")`);
    }
    // Only the bar is looked at here, and drawing the decks takes most of the time.
    if (!shots)
      await e(
        `document.head.insertAdjacentHTML("beforeend","<style>main>:not(header,dialog,.windowTools){display:none!important}</style>")`,
      );
    if (!voice) return;
    await e(`put("full")`);
    await until(`!!document.querySelector('[data-id="voice-join"]')`);
    await click("voice-join");
    const outputs = `[...document.querySelector('[data-id="voice-output"]')?.options??[]].filter(o=>o.value&&o.value!=="x")`;
    await until(outputs + ".length>0");
    await e(`(()=>{const o=${outputs}.at(-1),s=o.parentNode;
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,"value").set.call(s,o.value);
      s.dispatchEvent(new Event("change",{bubbles:true}))})()`);
    const push = await e(
      `document.querySelector('[data-id="voice-push"]').checked`,
    );
    if (push !== (voice === "push")) await click("voice-push");
    if (noMic)
      await e(`navigator.mediaDevices.getUserMedia=async()=>{
        throw new DOMException("No microphone","NotFoundError");
      }`);
    // The button waits for the devices.
    await until(
      `(document.querySelector('[data-id="voice-confirm"]:enabled')?.click(),!!document.querySelector(".voiceBar"))`,
    );
  };
  const recordButton = (record, performance) =>
    record ? (performance ? "end-set" : "capture") : "record";
  const put = async (room, record, performance) => {
    await e(
      `document.querySelector('[data-id="toolbar-${performance ? "performance" : "practice"}"]').click()`,
    );
    await e(`put(${JSON.stringify(room)},${record})`);
    await until(
      `!!document.querySelector('[data-id="${recordButton(record, performance)}"]')&&!!document.querySelector("header .playRequest")===${room === "full"}
       &&!!document.querySelector('[data-id="voice-join"],[data-id="voice-options"]')===${!!room}&&!!document.querySelector(".performanceClock")===${performance}
       &&(${JSON.stringify(room)}!=="pair"||document.querySelectorAll(".roomFaces>span").length===2)`,
    );
  };
  const bar = async (name, width, height = 44) => {
    const { data } = await call("Page.captureScreenshot", {
      format: "png",
      clip: { x: 0, y: 0, width, height, scale: 1 },
    });
    writeFileSync(join(shots, name + ".png"), Buffer.from(data, "base64"));
  };
  const check = async (state, must, widths, texts) => {
    for (const width of widths) {
      await size(width);
      for (const [text, bad, without] of await e(
        `sweep(${JSON.stringify(must)},${JSON.stringify(texts)})`,
      )) {
        looks++;
        for (const b of bad)
          faults.set(b, [
            ...(faults.get(b) ?? []),
            `${width} at ${text}%, ${state}, without ${without || "nothing"}`,
          ]);
      }
    }
  };

  if (shots) {
    await open({ visuals: true, update: "" });
    await put("pair", true, false);
    for (const width of [least, 768, 930, 1100, 1360, 1440, 1600, 1920, 2560]) {
      await check(
        "owner",
        ['[data-id="room"]', ".visualsWord"],
        [width],
        [100],
      );
      await bar("owner-" + width, width);
    }
  } else {
    // [Visuals, a shared window, an update, the call]
    for (const [visuals, share, update, voice] of [
      [false, false, "", ""],
      [true, false, "", ""],
      [true, false, "ready", "push"],
      [true, true, "restart", "push"],
      [true, true, "ready", "voice"],
      [false, false, "restart", "voice"],
    ]) {
      await open({ visuals, share, update, voice });
      console.log(Math.round(performance.now() / 1000) + " s, " + looks);
      for (const room of voice ? ["pair", "full"] : [null, "pair", "full"])
        for (const record of [false, true])
          for (const performance of [false, true]) {
            await put(room, record, performance);
            const state = { visuals, share, update, voice, room, record };
            await check(
              JSON.stringify({ ...state, performance }),
              [
                '[data-id="room"]',
                visuals && ".visualsWord",
                share && ".vjStopWindow",
                update && '[data-id="title-update"]',
                voice === "push" && '[data-id="voice-talk"]',
                voice === "voice" && '[data-id^="voice-"][data-id$="mute"]',
                record && `[data-id="${recordButton(record, performance)}"]`,
              ].filter(Boolean),
              widths,
              texts,
            );
          }
    }
    // A call can start without a mic. Its longer button must leave room
    // for the profile even with a pending request and a shared window.
    await open({
      visuals: true,
      share: true,
      update: "restart",
      voice: "voice",
      noMic: true,
    });
    await put("full", false, false);
    await until(
      `document.querySelector(".voiceMute")?.innerText==="Turn on mic"`,
    );
    await check(
      "no microphone",
      [".profileButton", ".voiceMute", ".vjStopWindow", '[data-id="room"]'],
      [least, 768, 900, 901, 930],
      texts,
    );
    // With room for it, nothing is missing. Every width in between is right.
    await open({ visuals: true, update: "" });
    await put("pair", true, false);
    await size(3840);
    assert.equal((await e("sweep([],[100])"))[0][2], "");
    const between = Array.from({ length: 60 }, (_, i) => least + i * 34);
    await check("the picture", ['[data-id="capture"]'], between, [90]);
    // MIDI Learn has the whole window, and the same three buttons.
    await click("map-decks");
    await until(`!!document.querySelector(".mapTitle .windowTools")`);
    await check("MIDI Learn", ['[data-id="learn-done"]'], widths, texts);
    await click("learn-done");
    await until(`!document.querySelector(".mapDesk")`);
    // Panels and dialogs leave the corner free, and a dialog has the buttons too.
    await e(`document.head.lastElementChild.remove()`);
    const cancel = () =>
      e(
        `[...document.querySelectorAll("dialog[open]")].at(-1).dispatchEvent(new Event("cancel",{cancelable:true}))`,
      );
    for (const [what, ids, open] of [
      ["Layout", ["viewPrefs"], ".preferences"],
      ["Settings", ["menu-File", "settings"], "dialog .settingsPage"],
      ["the room", ["room"], "dialog .inRoom"],
      ["Beatport", ["menu-Library", "beatport-open"], "dialog .bpStudio"],
    ]) {
      await size(1920);
      await e(`sweep([],[100])`);
      for (const id of ids) {
        await until(`!!document.querySelector('[data-id="${id}"]')`);
        await click(id);
      }
      await until(`!!document.querySelector("${open}")`);
      await check(what, [], [least, 930, 1360, 1920], [80, 100, 225]);
      if (what === "Layout") await click("viewPrefs");
      else await cancel();
      await until(`!document.querySelector("${open}")`);
    }
    // The cog opens Settings. Settings has its close button in the same place.
    for (const width of [least, 930, 1920]) {
      await size(width);
      await e(`sweep([],[100])`);
      const [x, y] = await e(
        `(()=>{const r=document.querySelector('[data-id="title-settings"]').getBoundingClientRect();return [r.left+r.width/2,r.top+r.height/2]})()`,
      );
      for (const open of [true, false]) {
        for (const type of ["mousePressed", "mouseReleased"])
          await call("Input.dispatchMouseEvent", {
            type,
            x,
            y,
            button: "left",
            clickCount: 1,
          });
        await until(
          `!!document.querySelector("dialog .settingsPage")===${open}`,
        );
      }
    }
    // The smallest window.
    await e(
      `snap.pads.banks=n8(i=>["hot","jump","loop","sampler"][i%4]);snap.view.board.decks.forEach(d=>d.owner="solo");put(null)`,
    );
    for (const height of [low, 816]) {
      await size(least, height);
      await e(`sweep([],[100])`);
      for (const fault of await e("whole()"))
        faults.set(fault, [`${least} x ${height}`]);
      // Its cards are whole, and leave the window buttons free.
      for (const fault of await e(`(async()=>{
        const bad=[],corner=document.querySelector(".windowTools").getBoundingClientRect();
        for(const b of document.querySelectorAll("main [popovertarget]")){
          if(!b.offsetWidth)continue;
          b.click();await frame();
          const card=b.popoverTargetElement,r=card.getBoundingClientRect();
          if(r.left<0||r.top<0||r.right>innerWidth||r.bottom>innerHeight)bad.push("the card of "+name(b)+" is cut");
          if(r.right>corner.left&&r.top<corner.bottom)bad.push("the card of "+name(b)+" is on the window buttons");
          card.hidePopover();await frame();
        }
        return bad})()`))
        faults.set(fault, [`${least} x ${height}`]);
    }
    // Every menu is whole, also from the smallest bar with the largest text.
    for (const [width, text] of [
      [least, 100],
      [least, 225],
      [1920, 100],
      [1920, 225],
    ]) {
      await size(width);
      await e(`sweep([],[${text}])`);
      const cut = await e(`(async()=>{
        const trigger=document.querySelector(".menuTrigger"),cut=[];
        if(trigger.offsetWidth)trigger.click();
        for(const b of document.querySelectorAll(".menuBar>div>button")){
          b.click();await frame();
          const list=document.querySelector(".menuList"),r=list.getBoundingClientRect();
          for(const x of [r.left+4,r.right-4])
            if(x<0||r.right>innerWidth||r.bottom>innerHeight||document.elementFromPoint(x,r.top+12)?.closest(".menuList")!==list)cut.push(b.dataset.id);
          b.click();await frame();
        }
        document.dispatchEvent(new PointerEvent("pointerdown",{bubbles:true}));
        return cut})()`);
      if (cut.length) faults.set("menus cut: " + cut, [`${width} at ${text}%`]);
    }
  }
} finally {
  edge?.close();
  server.close();
}
for (const [fault, at] of faults)
  console.log(`${fault}: ${at.length} times, as in ${at[0]}`);
assert.ok(looks > 0, "No title bars checked");
assert.equal(faults.size, 0);
console.log(`${looks} title bars passed`);
process.exit(0);
