// The vocal strip must not cover a cue, the music or a prepared audio bar.
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import process from "node:process";
import { openDesk } from "./view-fixture.mjs";
import { mock } from "./fake-desk.mjs";

const source =
  mock +
  `
{
  const [a,b]=snap.view.board.decks;
  a.parts=b.parts=7;
  songs[0].phrases=["intro","build","drop","phrase","break","phrase","build","drop","outro"]
    .map((kind,i)=>({at:48000*33*i,kind,origin:"detected"}));
  snap.stems={available:true,decks:n8(i=>i?null:{id:a.id,rev:a.rev,enabled:true,
    preparing:true,active:[26],ready:[{from:0,until:26},{from:30,until:48}],
    vocals:[[15,95],[110,180],[212,228],[260,285],[389,429],[460,477],[510,566]]})};
  const old=window.__TAURI_INTERNALS__.invoke;
  window.__TAURI_INTERNALS__.invoke=async(cmd,args)=>{
    if(cmd!=="waveform")return old(cmd,args);
    const n=45000,bins=new Uint8Array(n*6);
    for(let i=0;i<n;i++){
      const amp=65+52*Math.exp(-(i%60)/9)+23*Math.sin(i/1200);
      bins[i*4]=amp*2;bins[i*4+1]=amp;bins[i*4+2]=60;bins[i*4+3]=95;
      bins[4*n+2*i]=128+amp;bins[4*n+2*i+1]=128-amp;
    }
    return bins.buffer;
  };
  window.by=s=>document.querySelector(s);
  window.color=()=>getComputedStyle(by(".vocalSection")).backgroundColor;
  window.rect=s=>by("[data-point=overview0] "+s).getBoundingClientRect().toJSON();
  window.byId=id=>by('[data-id="'+id+'"]');
}
`;
const { install, server, call, key, e, until, size, shot, dispose } =
  await openDesk("vocal-color", process.argv[2]);
const url =
  "http://127.0.0.1:" +
  server.address().port +
  "/index.html?library=15&decks=4";
const blue = "rgb(70, 159, 255)";
const pink = "rgb(245, 163, 237)";
async function settings() {
  for (const name of ["viewPrefs", "options-Waves"]) {
    await until("!!byId('" + name + "')");
    await e("byId('" + name + "').click()");
  }
  await until("!!by('[aria-label=\"Vocal bar Pink\"]')");
}
async function layout(width, height) {
  await size(width, height);
  await delay(330);
  const [bar, wave, pins, ready] = await e(
    '[".vocalSection",".waveSurface","> canvas",".stemRanges"].map(rect)',
  );
  assert.ok(
    bar.height >= 2 && bar.bottom <= wave.top && bar.bottom <= pins.top,
    JSON.stringify([bar, wave, pins]),
  );
  assert.ok(
    wave.height > 0 && wave.bottom <= ready.top && pins.bottom <= ready.top,
    JSON.stringify({ wave, pins, ready }),
  );
  assert.ok(Math.abs(bar.x - wave.x - (wave.width * 15) / 600) < 1);
  assert.ok(Math.abs(bar.width - (wave.width * 80) / 600) < 1);
  assert.ok(await e("!by('[data-point=overview1] .vocalSection')"));
  await shot("vocal-" + width);
}
try {
  await install(source);
  await call("Page.navigate", { url });
  await until('!!by(".vocalSection")');
  assert.equal(await e("color()"), blue);
  for (const [w, h] of [
    [1366, 768],
    [1024, 660],
    [800, 600],
    [1660, 980],
  ])
    await layout(w, h);
  await settings();
  await e("by('[aria-label=\"Vocal bar Pink\"]').click()");
  await until("color()===" + JSON.stringify(pink));
  await until(
    "JSON.parse(localStorage['test.settings']).values['view.vocalColor']==='Pink'",
  );
  await shot("vocal-pink");
  await call("Page.reload");
  await until('!!by(".vocalSection")');
  assert.equal(await e("color()"), pink);
  await settings();
  await until("!!byId('reset-view.vocalColor')");
  await e("byId('reset-view.vocalColor').click()");
  await until("color()===" + JSON.stringify(blue));
  await shot("vocal-reset");
  const edit = async (name) => {
    await e("by('[aria-label=\"" + name + " custom color\"]').click()");
    await until('!!by(".chooseColor")');
  };
  const enter = async (value) => {
    await e('by(".colorValues input").focus()');
    await call("Input.insertText", { text: value });
  };
  const apply = async () => {
    await e('by(".chooseColor .primary").click()');
    await until('!by(".chooseColor")');
  };
  await edit("Vocal bar");
  await enter("not hex");
  assert.equal(await e('by(".chooseColor .primary").disabled'), true);
  await e('by(".colorValues input").select()');
  await call("Input.insertText", { text: "2159FE" });
  assert.equal(await e('by(".chooseColor .primary").disabled'), false);
  await shot("vocal-picker");
  await apply();
  await until('color()==="rgb(33, 89, 254)"');
  await call("Page.reload");
  await until('!!by(".vocalSection")');
  assert.equal(await e("color()"), "rgb(33, 89, 254)");
  await settings();
  await edit("Vocal bar");
  await enter("#cfe");
  await key("Escape");
  await until('!by(".chooseColor") && !!by(".preferences")');
  assert.equal(await e("color()"), "rgb(33, 89, 254)");
  await e('byId("options-Decks").click()');
  await size(1024, 640);
  await delay(230);
  await edit("Deck 1");
  const box = await e('by(".satField").getBoundingClientRect().toJSON()');
  for (const [type, buttons, f] of [
    ["mousePressed", 1, 0.1],
    ["mouseMoved", 1, 0.75],
    ["mouseReleased", 0, 0.75],
  ]) {
    await call("Input.dispatchMouseEvent", {
      type,
      button: "left",
      buttons,
      x: box.left + f * box.width,
      y: box.top + 0.3 * box.height,
    });
  }
  await until('by(".colorValues label:nth-child(3) input").value==="75"');
  const hex = await e('by(".colorValues input").value');
  await shot("deck-picker");
  await apply();
  await until(
    'getComputedStyle(by(".deck")).getPropertyValue("--a").trim()==="' +
      hex +
      '"',
  );
  await shot("deck-changed");
} finally {
  await dispose();
}
