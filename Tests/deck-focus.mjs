// Headless desk. Swap the physical jog targets without changing any controller
// or starting an audio device. Usage: node Tests/deck-focus.mjs [png folder]
import console from "node:console";
import process from "node:process";
import assert from "node:assert/strict";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { build } from "vite";
import { viewFixture, openWindow } from "./view-fixture.mjs";
import { mock } from "./fake-desk.mjs";
import { selectionOutline } from "./selection-outline.mjs";

const suite = viewFixture("jog", process.argv[2]);
const outDir = join(suite.temp, "dist");
await build({ logLevel: "error", build: { outDir } });
const fixture = `{
  const page={locked:false,deckCount:4,mirror:ask.has("mirror"),flipRows:ask.has("mirror"),quantize:ask.has("quantize")};
  localStorage.setItem("selecta-desktop.desk.2.preset","keyboard");
  localStorage.setItem("selecta-desktop.desk.2",JSON.stringify({mode:"stack",padLayout:true,pages:{stack:page}}));
  catalog??={local:{},jumps:[-1,1,-4,4,-16,16,-64,64],playlists:[]};
  const cues=["Intro","Vocal in","Drop 1","Vocal breakdown","Build up","Drop 2","Mix out","16 bar loop"].map((name,slot)=>({key:"c"+slot,name,slot,at:48000*(10+slot*25),kind:"hot"}));
  const icons=["mark","vocal","drop","drums","rise","drop","leave","loop"];
  const inks=["sky","pink","red","violet","gold","orange","mint","light"];
  for(let i=0;i<4;i++)catalog.local[id(i)]={manual:true,pinned:[],hidden:[],cues,styles:Object.fromEntries(cues.map((c,n)=>[c.key,{ink:inks[n],icon:icons[n]}]))};
  const bridge=window.__TAURI_INTERNALS__,invoke=bridge.invoke;
  bridge.invoke=async(cmd,a)=>{
    if(cmd!=="waveform")return invoke(cmd,a);
    const bins=45000,raw=new Uint8Array(bins*6);
    for(let i=0;i<bins;i++){
      const v=Math.exp(-.17*(i%52)),amp=56+39*v+24*Math.sin(i*.07);
      raw[4*i]=amp*2;raw[4*i+1]=60+110*v;
      raw[4*i+2]=amp;raw[4*i+3]=50+40*Math.cos(i);
      raw[4*bins+2*i]=128+amp;raw[4*bins+2*i+1]=128-amp;
    }
    return raw.buffer;
  };
  snap.pads.banks=n8(()=>"hot");
  snap.view.board.tempo_master=0;
  snap.view.board.decks[1].sync=true;
  snap.view.board.decks[1].leader=0;
  window.layers=(left,right)=>{snap.pads.layer=n8(i=>i===left||i===right);snap.token++};
  layers(0,3);
}`;

function contrast(foreground, background) {
  const luminance = (s) =>
    s
      .match(/\d+/g)
      .slice(0, 3)
      .reduce((total, v, i) => {
        const x = Number(v) / 255;
        return (
          total +
          [0.2126, 0.7152, 0.0722][i] *
            (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4)
        );
      }, 0);
  const a = luminance(foreground),
    b = luminance(background);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

const session = await openWindow(suite, outDir);
try {
  const { server, edge, call, e, shot } = session;
  await call("Page.enable");
  await call("Page.addScriptToEvaluateOnNewDocument", {
    source: "localStorage.clear();" + mock + fixture,
  });
  const until = async (expr) => {
    for (let n = 0; n < 70; n++) {
      if (await e(expr)) return;
      await delay(80);
    }
    throw Error("Timed out waiting for " + expr + " " + edge.logs.slice(-2));
  };
  const read = () =>
    e(`[0,1,2,3].map(i=>{
    const box=document.querySelector('[data-point="deck'+i+'"]'), head=box.querySelector(".deckHead"), number=box.querySelector(".deckNo");
    const lane=document.querySelector('[data-point="wave'+i+'"]'), badge=lane.querySelector(".waveId"), css=getComputedStyle;
    const frame=css(box,"::before");
    const r=x=>{const b=x.getBoundingClientRect();return [b.left,b.top,b.width,b.height]};
    const controls=[...box.querySelectorAll(".helpers button > span:first-child,.bankModes button > span")];
    const dots=[...box.querySelectorAll(".helpers :is(.tempoMaster,.syncSwitch,.lockSwitch) > span")]
      .filter(x=>css(x,"::before").display!=="none")
      .map(x=>r(x)[0]-r(box.querySelector(".helpers"))[0]);
    const clipped=controls.filter(x=>{
      const b=x.getBoundingClientRect(),p=x.parentElement.getBoundingClientRect();
      return b.width&&(b.left<p.left-.5||b.right>p.right+.5||b.top<p.top-1||b.bottom>p.bottom+1);
    }).map(x=>x.textContent);
    return {deck:box.dataset.jog||null, lane:lane.parentElement.dataset.jog||null,number:number.querySelector("span")?.textContent||null,
      side:JSON.parse(css(badge,"::before").content.startsWith('"')?css(badge,"::before").content:"null"),
      outline:frame.borderLeftStyle, thickness:parseFloat(frame.borderLeftWidth), tint:frame.borderLeftColor,
      header:css(head).backgroundColor,gradient:css(head).backgroundImage,stripe:css(head).borderTopWidth,
      text:css(badge).color,fill:css(badge).backgroundColor,tools:r(box.querySelector(".helpers"))[2],
      keys:box.querySelectorAll(".bankKeys button").length,
      tabs:[...box.querySelectorAll(".bankModes > *")].filter(x=>x.offsetWidth).map(r),
      bank:r(box.querySelector(".bank"))[2],clipped,dots,
      geometry:[box,head,number,badge.parentElement,box.querySelector(".helpers"),box.querySelector(".bankModes"),box.querySelector(".bankKeys button")].map(r)};
  })`);
  for (const [width, height, dpr, text, flags = ""] of [
    [1920, 1080, 1, 100],
    [1536, 864, 1.25, 125],
    [1366, 768, 1, 100, "mirror"],
    [1280, 720, 1.5, 100, "quantize"],
    [960, 660, 1, 100],
    [768, 432, 1.25, 100],
    [2194, 1234, 1.75, 150],
    [1024, 700, 1, 200],
    [1440, 900, 1, 225],
    [1920, 1080, 1, 80],
  ]) {
    const name = [width, height, dpr, text].join("-");
    await call("Emulation.setDeviceMetricsOverride", {
      width,
      height,
      deviceScaleFactor: dpr,
      mobile: false,
    });
    await call("Page.navigate", {
      url:
        "http://127.0.0.1:" +
        server.address().port +
        "/index.html?playing&decks=4&text=" +
        text +
        "&" +
        flags,
    });
    await until(
      'document.querySelectorAll(".deck .bank.hot").length===4 && document.querySelectorAll(".wideWave[data-bins] .waveId").length===4',
    );
    await delay(260);
    const check = async (expected) => {
      const rows = await read();
      for (const [i, d] of rows.entries()) {
        const side = expected[i] ?? null;
        assert.deepEqual(
          [d.deck, d.lane, d.number, d.side],
          Array(4).fill(side),
          name + " deck " + i,
        );
        assert.equal(d.gradient, "none");
        assert.equal(d.stripe, "0px");
        assert.equal(d.outline, side ? "solid" : "none");
        if (side) {
          assert.ok(d.thickness >= 1.5 && d.thickness <= 2.5);
          assert.ok(contrast(d.tint, d.header) > 3);
          assert.ok(contrast(d.text, d.fill) > 4.5);
          if (dpr === 1 && text === 100)
            await selectionOutline(edge.page, '[data-point="deck' + i + '"]');
        }
        assert.equal(d.keys, 8);
        assert.deepEqual(d.clipped, [], name + " deck " + i);
        if (d.tools > 86) {
          assert.equal(d.dots.length, 3);
          assert.ok(Math.min(...d.dots) >= 4, name + " indicator padding");
          assert.ok(
            Math.max(...d.dots) - Math.min(...d.dots) < 0.51,
            name + " deck " + i + " indicators " + d.dots,
          );
        }
      }
      return rows;
    };
    const a = await check({ 0: "L", 3: "R" });
    if (process.argv[2]) await shot(name);
    await e("layers(2,1)");
    await until(
      'document.querySelector("[data-point=deck2]").dataset.jog==="L"',
    );
    const b = await check({ 2: "L", 1: "R" });
    assert.deepEqual(
      a.map((r) => r.geometry),
      b.map((r) => r.geometry),
      name + " controls moved",
    );
    await e('snap.pads.banks.fill("jump");snap.token++');
    await until('document.querySelectorAll(".bank.jump").length===4');
    const jump = await check({ 2: "L", 1: "R" });
    assert.deepEqual(
      jump.map((row) => row.tabs),
      b.map((row) => row.tabs),
      name + " pad mode buttons moved",
    );
    assert.deepEqual(
      jump.map((row) => row.bank),
      b.map((row) => row.bank),
      name + " Jump and Hot Cue should fill the same space",
    );
    if (width === 1920 && text === 100) assert.ok(a[0].tools < 110);
    await e("layers(-1,-1)");
    await until(
      '!document.querySelector(".deck[data-jog], .stacked [data-jog]")',
    );
    console.log(name, "passed");
  }
  assert.deepEqual(edge.logs, []);
} finally {
  session.close();
}
