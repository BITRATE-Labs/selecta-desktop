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
  window.pref=id=>document.querySelector('[data-id="'+id+'"]');
  window.preset=value=>{
    pref("display-preset").click();
    pref("display-preset-"+value).click();
  };
  // Read from Play outward on both sides of the mixer.
  window.padOrder=i=>{
    const deck=modeRow(i).closest(".instruments");
    const x=deck.querySelector(".play").getBoundingClientRect().left;
    const distance=el=>Math.abs(el.getBoundingClientRect().left-x);
    return [...deck.querySelectorAll(".bank,.quickBank")].filter(el=>el.offsetWidth)
      .sort((a,b)=>distance(a)-distance(b))
      .map(el=>el.classList.contains("bank")?"main":el.dataset.pointerGroup.slice(6));
  };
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
const pins = ["jump", "hot", "memory", "loop", "sampler"];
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
async function equalPadSizes() {
  await size(1920, 1080);
  await navigate("library=18&decks=2");
  for (const id of ["viewPrefs", "options-Decks", "deck-count-2", "doneView"]) {
    await until(`!!pref("${id}")`);
    await e(`pref("${id}").click()`);
  }
  await until('document.querySelectorAll(".bankModes").length===2');
  const sizes = {};
  for (const bank of pins.filter((k) => k !== "memory")) {
    await e(`[0,1].forEach(i=>switchMode(i,"${bank}"))`);
    await until(`document.querySelectorAll(".bank.${bank}").length===2`);
    sizes[bank] = await e(`[0,1].map(i=>{
      const row=modeRow(i);
      const box=el=>{const r=el.getBoundingClientRect();return [r.x,r.y,r.width,r.height]};
      return [box(row), ...[...row.parentElement.querySelectorAll(".bankKeys > button")].map(box)];
    })`);
    for (const [tabs, ...keys] of sizes[bank]) {
      assert.equal(keys.length, 8);
      assert.ok(
        keys[3][0] + keys[3][2] - keys[0][0] > tabs[2] - 5,
        `${bank} should use all the space below the pinned tabs`,
      );
    }
    if (bank === "jump") await shot("two-deck-jump");
    assert.deepEqual(
      sizes[bank],
      sizes.jump,
      `Keep both pad banks still on ${bank}`,
    );
  }
  // Memory fills the same grid. Without a cue only its last place is used.
  await e(
    '[0,1].forEach(i=>modeRow(i).querySelector("[data-bank=memory]").click())',
  );
  await until('document.querySelectorAll(".bank.memory").length===2');
  const last = await e(`[0,1].map(i=>{
    const keys=modeRow(i).parentElement.querySelectorAll(".bankKeys button");
    const r=keys[0].getBoundingClientRect();
    return [keys.length,r.x,r.y,r.width,r.height];
  })`);
  assert.deepEqual(
    last,
    sizes.jump.map((side) => [1, ...side[8]]),
  );
  await e(
    '[0,1].forEach(i=>modeRow(i).querySelector("[data-bank=sampler]").click())',
  );
  await until('!document.querySelector(".bank.memory")');
  await e("padActions.length=0");
}
async function widePads() {
  const press = async (id) => {
    const button = 'pref("' + id + '")';
    await until("!!" + button);
    await e(button + ".click()");
  };
  await size(3840, 2160);
  await until("modeRow(0).closest('.deck').offsetWidth>1200");
  assert.equal(await e("!!document.querySelector('.widePads')"), false);
  await press("viewPrefs");
  await press("options-Decks");
  await press("pref-widePads");
  await until(
    "padOrder(0).join()==='main,hot,memory,loop' && padOrder(1).join()==='main,hot,memory,loop'",
  );
  await press("edit-wide-pad-tabs");
  await click("Move Memory cue to menu");
  await click("Move Loop up");
  await click("Add Key shift to tabs");
  await shot("extra-pad-order");
  await save();
  await until("padOrder(0).join()==='main,loop,hot,key'");
  await press("doneView");
  await size(2900, 1600);
  await until("padOrder(0).join()==='main,loop,hot'");
  await size(2300, 1300);
  await until("padOrder(0).join()==='main,loop'");
  await size(3840, 2160);
  await until("padOrder(0).join()==='main,loop,hot,key'");
  await e('switchMode(0,"loop",1)');
  await until(
    "padOrder(0).join()==='main,jump,hot,key' && padOrder(1).join()==='main,loop,hot,key'",
  );
  await shot("wide-pads");
  await size(1366, 768);
  await until("padOrder(0).join()==='main'");
  await size(3840, 2160);
  await until("padOrder(0).join()==='main,jump,hot,key'");
  await e('preset("controller")');
  await until("!document.querySelector('.widePads')");
  await e('preset("keyboard")');
  await until("padOrder(0).join()==='main,jump,hot,key'");
  await press("viewPrefs");
  await press("view-mix");
  await until("!document.querySelector('.widePads')");
  await press("view-stack");
  await until("padOrder(0).join()==='main,jump,hot,key'");
  await press("doneView");
  await navigate("library=18&wide");
  await until(
    "!!document.querySelector('.quickBank') && padOrder(0).join()==='main,loop,hot,key'",
  );
  await open();
  for (const mode of ["Loop", "Hot cue", "Key shift"])
    await click("Move " + mode + " to menu");
  await save();
  await until("!document.querySelector('.widePads')");
  await e('switchMode(0,"keyboard",1)');
  await until("padOrder(0).join()==='main,jump'");
  assert.equal(await e("snap.pads.pages[0]"), 1);
  await press("viewPrefs");
  await press("options-Decks");
  await press("pref-widePads");
  await until("!document.querySelector('.widePads')");
  await press("doneView");
  assert.deepEqual(await e("padActions"), []);
}
try {
  await install(setup);
  await equalPadSizes();
  await size(1920, 1080);
  await navigate("library=18");
  await until('!!document.querySelector(".bankTab")');
  const start = await check("jump", pins);
  await e('selectMode("fx2")');
  const added = await check("fx2", [...pins, "fx2"]);
  assert.ok(added.width >= start.width, JSON.stringify({ start, added }));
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
  const chosen = ["jump", "hot", "memory", "fx2", "sampler"];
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
  assert.ok(
    await e(
      'document.querySelector(".savePadTabs .primary").getBoundingClientRect().bottom <= innerHeight',
    ),
    "Keep Save visible when editing all tabs in a short window",
  );
  await e('document.querySelector(".savePadTabs .bare").click()');
  await save();
  await check("jump", pins);
  await widePads();
  console.log("Pad tabs, wide deck opt-in and extra pad priority passed");
} finally {
  await dispose();
}
