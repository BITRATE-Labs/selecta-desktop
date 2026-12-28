// The same row follows a deck's current pad mode, including controller changes.
import assert from "node:assert/strict";
import console from "node:console";
import { setTimeout as delay } from "node:timers/promises";
import { openDesk } from "./view-fixture.mjs";
import { mock } from "./fake-desk.mjs";

const { navigate, e, shot, until, install, dispose, size } =
  await openDesk("pad-tabs");
const setup =
  mock +
  `
{
  const raw=__TAURI_INTERNALS__.invoke;
  snap.pads.banks.fill("jump");
  if (catalog) catalog.jumps=[-1,1,-4,4,-16,16,-64,64];
  window.padActions=[];
  window.switchMode=(side,bank,page=0)=>{
    snap.pads.banks[side]=bank;
    snap.pads.pages[side]=page;
    snap.token++;
    window.dispatchEvent(new Event("desk-changed"));
  };
  __TAURI_INTERNALS__.invoke=async(cmd,a)=>{
    if(a?.req?.cmd!=="bank")return raw(cmd,a);
    const q=a.req; padActions.push(q);switchMode(q.side,q.bank,q.page);
  };
  window.modeRow=i=>document.querySelector('[data-id="pad-mode-'+i+'"]').closest(".bankModes");
  window.tabsOn=i=>[...modeRow(i).querySelectorAll(".bankTab")].filter(x=>x.offsetWidth).map(x=>x.dataset.bank);
  window.selectMode=k=>{
    const select=modeRow(0).querySelector("select");
    select.value=k;select.dispatchEvent(new Event("change",{bubbles:true}));
  };
  window.padStats=()=>{
    const row=modeRow(0), box=row.getBoundingClientRect(), tabs=[...row.querySelectorAll(".bankTab")];
    const bad=[],labels=[];
    for(const tab of tabs){
      const live=[...tab.querySelectorAll("span")].filter(s=>s.offsetWidth);
      const a=tab.getBoundingClientRect(),b=live[0]?.getBoundingClientRect();
      labels.push(live[0]?.textContent);
      if(live.length!==1||b.left<a.left-.55||b.right>a.right+.55||b.bottom>a.bottom+1||b.top<a.top-1)
        bad.push([tab.dataset.bank,live.length,a.width,b?.width,a.height,b?.height]);
    }
    return {bad,width:Math.round(box.width),labels,selected:tabs.filter(t=>t.ariaPressed==="true").map(t=>t.dataset.bank)};
  };
}`;
const pins = ["jump", "hot", "loop", "sampler"];
const click = async (name) =>
  e(
    "document.querySelector('.padTabEditor [aria-label=\"" +
      name +
      "\"]').click()",
  );
const open = async () => {
  await e('selectMode("customize")');
  await until('document.querySelector(".padTabEditor")!=null');
};
const save = async () => {
  await e('document.querySelector(".savePadTabs .primary").click()');
  await until('!document.querySelector(".padTabEditor")');
};
const check = async (mode, tabs) => {
  await until(
    'tabsOn(0).join() === "' +
      tabs.join() +
      '" && modeRow(0).querySelector(".bankTab[aria-pressed=true]")?.dataset.bank==="' +
      mode +
      '"',
  );
  const stats = await e("padStats()");
  assert.deepEqual(stats.selected, [mode]);
  assert.deepEqual(stats.bad, [], JSON.stringify(stats));
  return stats;
};
try {
  await install(setup);
  await size(1920, 1080);
  await navigate("library=18");
  await until('!!document.querySelector(".bankTab")');
  const start = await check("jump", pins);
  await e('selectMode("fx2")');
  const added = await check("fx2", [...pins, "fx2"]);
  assert.ok(added.width > start.width, JSON.stringify({ start, added }));
  assert.deepEqual(await e("tabsOn(1)"), pins);
  assert.deepEqual(
    await e(
      '[...modeRow(0).querySelector("select").options].map(o=>o.value).filter(Boolean)',
    ),
    ["fx", "fx2", "keyboard", "key", "customize"],
  );
  await until(
    'modeRow(0).parentElement.querySelectorAll(".bankKeys > button").length===8',
  );
  await shot("fifth");
  for (const [w, h] of [
    [1536, 864],
    [1366, 768],
    [1024, 640],
    [760, 432],
    [1920, 1080],
  ]) {
    await size(w, h);
    await delay(180);
    console.log(w, await check("fx2", [...pins, "fx2"]));
    if (w === 1366 || w === 760) await shot("tabs-" + w);
  }
  await e('switchMode(0,"keyboard",1)');
  await check("keyboard", [...pins, "keyboard"]);
  await open();
  await click("Move Loop to menu");
  await click("Add Pad FX 2 to tabs");
  await click("Move Pad FX 2 up");
  await shot("customize");
  await save();
  const chosen = ["jump", "hot", "fx2", "sampler"];
  await check("keyboard", [...chosen, "keyboard"]);
  assert.deepEqual(await e("tabsOn(1)"), chosen);
  assert.equal(await e("snap.pads.pages[0]"), 1);
  assert.equal(await e("padActions.length"), 1);
  await e('modeRow(0).querySelector("[data-bank=fx2]").click()');
  await check("fx2", chosen);
  await navigate("library=18&again");
  await until('!!document.querySelector(".bankTab")');
  await check("jump", chosen);
  await open();
  for (const label of ["Loop", "Keyboard", "Pad FX 1", "Key shift"])
    await click("Add " + label + " to tabs");
  await save();
  const all = [...chosen, "loop", "keyboard", "fx", "key"];
  for (const w of [1920, 1366, 1024, 760]) {
    await size(w, Math.round(w * 0.565));
    await delay(180);
    console.log("all", w, await check("jump", all));
  }
  await open();
  await e('document.querySelector(".savePadTabs .bare").click()');
  await save();
  await check("jump", pins);
  console.log("Pad tabs passed");
} finally {
  await dispose();
}
