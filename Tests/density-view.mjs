// Keep deck waveforms legible while preserving the transport, pads and library.
import { mock } from "./fake-desk.mjs";
import { openDesk } from "./view-fixture.mjs";
import { setTimeout as delay } from "node:timers/promises";
import assert from "node:assert/strict";
import console from "node:console";

const { install, navigate, e, size, shot, until, dispose, call } =
  await openDesk("density");
const scene =
  mock +
  `
catalog.jumps=[-1,1,-4,4,-16,16,-64,64];
snap.pads.banks.fill("jump");
snap.record=[1,false,true,false,0];
snap.room.online=true;
snap.stems={available:true,decks:n8(i=>i>1?null:{id:id(i),rev:1,ready:[{from:0,until:46}],preparing:true,active:[46],vocals:[[30,110]]})};
snap.room.arriving=n8(i=>i!==1?null:{id:id(i),rev:1,length:48000*300,available:[0,48000*300],pages:12});
window.qid=id=>document.querySelector('[data-id="'+id+'"]');
window.over=()=>document.querySelector('[data-point=overview0]');
const incoming=snap.room.arriving, readyStems=snap.stems.decks;
window.strips=(stems,room)=>{
 snap.stems.decks=stems?readyStems:n8(()=>null);
 snap.room.arriving=room?incoming:n8(()=>null);
 snap.token++;dispatchEvent(new Event("desk-changed"));
};
window.overviewBox=()=>{
 const deck=document.querySelector('[data-point=overview1]');
 const els=[...deck.querySelectorAll('.waveSurface,canvas,.past,.needle')];
 window.waveLayers??=els;
 return els.map((el,i)=>{
   const rect=el.getBoundingClientRect();
   return [el.className,rect.y,rect.height,el===window.waveLayers[i]];
 });
};
window.measure=()=>{
 const h=el=>Math.round(el?.getBoundingClientRect()?.height??0);
 const all=[...document.querySelectorAll("section.deck")];
 const clipped=[], surfaces=[];
 for(const control of document.querySelectorAll(".monitor .fxRoute")){
   const r=control.getBoundingClientRect();
   if(!r.width)continue;
   if(r.height<25.9||r.bottom>control.nextElementSibling.getBoundingClientRect().top+.5)
     clipped.push([control.dataset.id,"hit area",r.height]);
   for(const el of control.children){
     const c=el.getBoundingClientRect();
     if(!c.width)continue;
     if(Math.abs((r.top+r.bottom-c.top-c.bottom)/2)>.5||c.left<r.left-1||c.right>r.right+1)
       clipped.push([control.dataset.id,el.tagName,c.width,r.width]);
   }
 }
 for(const deck of all){
   const r=deck.getBoundingClientRect();
   for(const surface of deck.querySelectorAll(".wave .waveSurface")){
     surfaces.push(surface.getBoundingClientRect().height);
   }
   for(const b of deck.querySelectorAll(".instruments button")){
     const bcr=b.getBoundingClientRect();
     if(bcr.width>0 && bcr.height>0 && (bcr.left<r.left-1||bcr.right>r.right+1||bcr.top<r.top-1||bcr.bottom>r.bottom+1))
       clipped.push([b.dataset.id??b.className,Math.round(bcr.bottom-r.bottom)]);
   }
 }
 return {count:all.length,deck:h(over()?.closest('.deck')),wave:h(over()),painted:Math.min(...surfaces),stack:h(document.querySelector("[data-point=wave0]")),play:h(qid("play0")),pad:h(qid("pad-0-7")),library:h(document.querySelector('.crate')),clipped:clipped.slice(0,4)};
};
window.setHeight=value=>{
 const el=qid("deck-wave-height");
 Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(el,String(value));
 el.dispatchEvent(new Event("input",{bubbles:true}));
};
`;
const click = async (id) => {
  await until('!!qid("' + id + '")');
  await e('qid("' + id + '").click()');
};
async function measure(w, h, scale = 1) {
  if (scale === 1) await size(w, h);
  else
    await call("Emulation.setDeviceMetricsOverride", {
      width: w,
      height: h,
      deviceScaleFactor: scale,
      mobile: false,
    });
  await delay(220);
  const data = await e("measure()");
  console.log(w, h, JSON.stringify(data));
  assert.deepEqual(data.clipped, []);
  assert.ok(
    data.painted >= 24,
    "Waveform below 24 px after reserving status bars",
  );
  assert.ok(
    data.pad >= 15 && data.play >= 28 && data.library > 100,
    "Usable controls at " + w + " x " + h,
  );
  return data;
}
async function zoom(key, expected) {
  for (const type of ["keyDown", "keyUp"])
    await call("Input.dispatchKeyEvent", { type, key, modifiers: 2 });
  await until("document.documentElement.dataset.textPercent==" + expected);
}
try {
  await install(scene);
  await navigate("library=100&decks=4");
  await until("!!window.over && !!over() && !!qid('play0')");
  await until(
    "!!document.querySelector('.overview .roomCoverage') && !!over().querySelector('.vocalRanges') && !!over().querySelector('.stemRanges')",
  );
  await until(
    'document.querySelector("[data-point=overview1] .waveSurface canvas")',
  );
  await delay(100);
  assert.ok(
    await e("!!qid('output-master')?.querySelector('i')"),
    "Master recording light",
  );
  await shot("master-recording");
  const loaded = await e("overviewBox()");
  assert.ok(loaded.length >= 5);
  for (const [stems, room] of [
    [false, false],
    [true, false],
    [false, true],
    [true, true],
  ]) {
    await e(`strips(${stems},${room})`);
    await until(
      `!!over().querySelector('.stemRanges')===${stems} && !!document.querySelector('.overview .roomCoverage')===${room}`,
    );
    await delay(60);
    assert.deepEqual(
      await e("overviewBox()"),
      loaded,
      "New progress strips moved the waveform",
    );
  }
  for (const [key, pct] of [
    ["-", 90],
    ["-", 80],
    ["0", 100],
    ["+", 110],
    ["0", 100],
  ]) {
    await zoom(key, pct);
    await measure(1360, 900, 1.25);
  }
  await click("size-up");
  await until("document.documentElement.dataset.textPercent==='110'");
  await zoom("-", 100);
  await click("size-down");
  await until("document.documentElement.dataset.textPercent==='90'");
  await click("size-reset");
  await until("document.documentElement.dataset.textPercent==='100'");
  await size(760, 400);
  await delay(180);
  await shot("short-workspace");
  assert.ok(
    await e(`(()=>{
    const body=document.querySelector(".workspaceBody");
    const {top,bottom}=body.getBoundingClientRect();
    for(const el of [...document.querySelectorAll(".deck"),document.querySelector(".crate")]){
      el.scrollIntoView({block:"nearest",behavior:"instant"});
      const r=el.getBoundingClientRect();
      if (r.top < top-1 || r.bottom > bottom+1 || r.height<120) return false;
    }
    return bottom<=document.querySelector("footer").getBoundingClientRect().top+1;
  })()`),
    "Every deck and the library fit above the zoom and status controls",
  );
  await shot("short-library");
  let previous = 0;
  for (const [w, h] of [
    [820, 600],
    [1024, 768],
    [1280, 720],
    [1366, 768],
    [1440, 900],
    [1920, 1080],
    [2560, 1440],
    [3840, 2160],
  ]) {
    const data = await measure(w, h);
    if (w === 1366 || w === 1920 || w === 3840) await shot("density-" + w);
    if (w >= 1920) assert.ok(data.wave > previous);
    previous = data.wave;
  }
  await click("viewPrefs");
  await click("options-Waves");
  await until("!!qid('deck-wave-height')");
  assert.deepEqual(
    await e("[qid('deck-wave-height').value,qid('deck-wave-height').disabled]"),
    ["27", false],
  );
  const base = await e("measure()");
  let smaller = 0;
  for (const pct of [10, 27, 42]) {
    await e("setHeight(" + pct + ")");
    await until("qid('deck-wave-height').value==" + pct);
    const adjusted = await measure(3840, 2160);
    assert.equal(adjusted.stack, base.stack);
    assert.equal(adjusted.deck, base.deck);
    assert.ok(adjusted.wave > smaller);
    smaller = adjusted.wave;
  }
  await e(
    "snap.view.board.decks.slice(2).forEach(d=>{d.id='0'.repeat(64);d.length=0}); snap.token++",
  );
  await click("options-Decks");
  for (const count of [2, 4, 6, 8]) {
    await click("deck-count-" + count);
    await until("measure().count===" + count);
    await measure(1920, 1080);
    await measure(3840, 2160);
  }
  await click("deck-count-4");
  await click("doneView");
  await navigate("library=100&decks=4");
  await until("!!window.over && !!over() && !!qid('play0')");
  const restored = await measure(3840, 2160);
  assert.equal(restored.wave, smaller);
  assert.equal(restored.stack, base.stack);
  // Wide panels can still have a short control strip. Both rows need room
  // for their labels, even with a large text scale and a tall overview.
  await navigate("library=100&decks=4&text=160");
  await until(
    "!!window.over && !!over() && document.documentElement.dataset.textPercent==160",
  );
  await e(
    'document.querySelector("main").style.setProperty("--desk-h","486px")',
  );
  const wide = await measure(3840, 2160);
  assert.ok(wide.deck >= 240 && wide.deck <= 244 && wide.pad >= 27);
  assert.ok(
    await e(`[...document.querySelectorAll(".instruments.withBank")].every(strip => {
    const box = selector => strip.querySelector(selector).getBoundingClientRect();
    const bank = box(".bank"), keys = box(".bankKeys"), tabs = box(".bankModes");
    return keys.width >= bank.width - 5 && tabs.width <= keys.width + 1 &&
      bank.width >= 300 &&
      [...strip.querySelectorAll(".bankKeys button")].every(button =>
        button.getBoundingClientRect().width <= 6.8 * parseFloat(getComputedStyle(button).fontSize)
      ) &&
      [...strip.querySelectorAll(".bankKeys button, .bankModes .bankTab")].every(button =>
        parseFloat(getComputedStyle(button).fontSize) < button.getBoundingClientRect().height * 0.78
      );
  })`),
    "Leave space around pad labels without stretching them across a wide deck",
  );
  await shot("wide-pad-height");
  await navigate("library=100&decks=2&text=100");
  await until("!!window.over && !!over() && !!qid('play0')");
  await measure(3840, 1600);
  await shot("wide-pad-limits");
  const bounds =
    await e(`[...document.querySelectorAll(".instruments.withBank .bankKeys button")].map(button => {
      const box = button.getBoundingClientRect(), font = parseFloat(getComputedStyle(button).fontSize);
      return [box.width,box.height,font];
    })`);
  assert.ok(
    bounds.length > 0 &&
      bounds.every(
        ([width, height, font]) =>
          width <= 6.8 * font && height <= 2.25 * font && height >= 25,
      ),
    "Cap pad width and height independently at normal text size " +
      JSON.stringify(bounds.slice(0, 2)),
  );
  for (const pct of [80, 160, 225]) {
    await navigate("library=100&decks=4&text=" + pct);
    await until(
      "!!window.over && !!over() && document.documentElement.dataset.textPercent==" +
        pct,
    );
    await measure(1360, 900);
    assert.equal(await e("qid('size-down').disabled"), pct === 80);
    assert.equal(await e("qid('size-up').disabled"), pct === 225);
    assert.equal(await e("qid('size-reset').textContent"), pct + "%");
    await click("viewPrefs");
    await click("view-mix");
    await until("!!document.querySelector('.deck .detail .waveSurface')");
    await measure(1360, 900);
    await measure(820, 600);
    await click("view-stack");
    await click("doneView");
  }
} finally {
  await dispose();
}
