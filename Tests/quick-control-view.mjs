import assert from "node:assert/strict";
import console from "node:console";
import { Buffer } from "node:buffer";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { mock } from "./fake-desk.mjs";
import { openDesk } from "./view-fixture.mjs";
import { controls } from "../web/cdp.mjs";
const { install, navigate, size, edge, call, e, shot, until, dispose, key } =
  await openDesk("quick-control", process.argv[2], () => process.argv[3]);
const { click } = controls(edge.page);
const code =
  mock +
  `
snap.room.online=true;
const base=__TAURI_INTERNALS__.invoke;
window.byId=id=>document.querySelector('[data-id="'+id+'"]');
window.choices=[];
__TAURI_INTERNALS__.invoke=async (cmd,args)=>{
  const req=args?.req;
  if(cmd==="request" && req?.cmd==="beatport" && req.op==="status")
    return {account:{signed:false}};
  if(cmd==="request" && req?.cmd==="deck_setting" && typeof req.on==="boolean"){
    window.choices.push([req.setting,req.on]);
    snap.deck_settings[req.setting]=req.on;
    snap.token++;
  }
  return base(cmd,args);
};
window.quick=id=>byId("quick-toggle-"+id);
window.flag=id=>quick(id)?.getAttribute("aria-checked");
window.jump=name=>[...document.querySelectorAll("dialog[open] button")].find(b=>b.innerText.trim()===name).click();
`;
async function press(key, code, n, modifiers = 0) {
  for (const type of ["rawKeyDown", "keyUp"])
    await call("Input.dispatchKeyEvent", {
      type,
      key,
      code,
      windowsVirtualKeyCode: n,
      modifiers,
    });
}
const search = async (text) => {
  await press("k", "KeyK", 75, 2);
  await until("document.activeElement===byId('quick-find')");
  await call("Input.insertText", { text });
};
const close = async () => {
  await e(
    "document.querySelector('dialog[open] .popHead button[aria-label=Close]').click()",
  );
  await until("!document.querySelector('dialog[open]')");
};
async function setupLayout(page) {
  const layout = await e(`(()=>{
    const d=document.querySelector("dialog[open]");
    const page=d.querySelector(".setupPage");
    const button=d.querySelector(".firstRun .primary").getBoundingClientRect();
    const bounds=d.getBoundingClientRect();
    return { clipped: d.scrollWidth>d.clientWidth || page.scrollWidth>page.clientWidth ||
      page.scrollHeight>page.clientHeight || d.scrollHeight>d.clientHeight,
      outside:bounds.top<0 || bounds.left<0 || bounds.right>innerWidth || bounds.bottom>innerHeight ||
        button.bottom>bounds.bottom };
  })()`);
  if (layout.clipped || layout.outside) {
    await shot("failed-step-" + page);
    console.log(
      await e(
        `[document.querySelector("dialog[open]"),document.querySelector(".setupPage"),...document.querySelector(".setupPage").children].map(el=>[el.className,el.clientWidth,el.scrollWidth,el.clientHeight,el.scrollHeight])`,
      ),
    );
  }
  assert.deepEqual(
    layout,
    { clipped: false, outside: false },
    "Setup layout at step " + page,
  );
}
async function setupPage(page) {
  await until(
    `document.activeElement?.matches(".setupPage h3") && document.getElementById("setup-progress")?.innerText==="Step ${page} of 5"`,
  );
  await setupLayout(page);
  if (page === 1 || page === 4) {
    const marks = await e(
      `[...document.querySelectorAll('.setupTracks .setupMarker')].map(x=>x.getBoundingClientRect().left)`,
    );
    assert.equal(marks.length, 2);
    assert.equal(marks[0], marks[1], "Smart Snap cues line up");
  }
}
async function checkTransport(id, action) {
  const shape = await e(`(()=>{
    const preview=byId("${id}").querySelector(".setupTransport");
    const actual=document.querySelector(".deck .transport");
    const radius=el=>getComputedStyle(el).borderRadius;
    const [top,play]=preview.children;
    const a=top.getBoundingClientRect(), b=play.getBoundingClientRect();
    return [
      radius(top)===radius(actual.querySelector("${action}")),
      radius(play)===radius(actual.querySelector(".playRing.play")),
      a.width===b.width && a.width>a.height && b.height>a.height && a.bottom<b.top
    ];
  })()`);
  assert.deepEqual(
    shape,
    [true, true, true],
    id + " matches the desk's transport",
  );
}
async function checkLargeWindow(page, name) {
  await size(3840, 2160);
  await setupLayout(page);
  const rect = await e(
    'document.querySelector("dialog[open]").getBoundingClientRect().toJSON()',
  );
  assert.ok(rect.width > 1000);
  if (process.argv[2]) {
    const clip = {
      x: Math.floor(rect.x) - 2,
      y: Math.floor(rect.y) - 2,
      width: Math.ceil(rect.width) + 4,
      height: Math.ceil(rect.height) + 4,
      scale: 1,
    };
    const { data } = await call("Page.captureScreenshot", {
      format: "png",
      clip,
    });
    writeFileSync(
      join(process.argv[2], name + "-4k.png"),
      Buffer.from(data, "base64"),
    );
  }
}

async function setupEntry() {
  await until(
    "!!byId('setup-wizard') && document.activeElement?.matches('.setupGuide h3')",
  );
  await setupLayout("entry");
  assert.equal(
    await e(
      "document.querySelector('.firstRun .primary')===byId('setup-wizard')",
    ),
    true,
  );
  assert.equal(await e("!!document.getElementById('setup-progress')"), false);
  assert.deepEqual(
    await e(
      "[...document.querySelectorAll('.setupPresets strong')].map(el=>el.innerText)",
    ),
    ["Rekordbox", "Selecta"],
  );
}
async function customize(scale = 100) {
  await navigate("library=40&fresh&text=" + scale);
  await until(
    `!!window.byId && !!byId('welcome-name') && document.documentElement.dataset.textPercent==='${scale}'`,
  );
  await e("jump('Customize')");
  await setupEntry();
  assert.deepEqual(await e("choices"), []);
}
async function express(id, preferred) {
  await customize();
  await click("[data-id=setup-" + id + "]");
  await until(
    `!document.querySelector('dialog[open]') && (byId('autoplay').ariaPressed==='true')===${preferred}`,
  );
  assert.deepEqual(
    await e(`[snap.deck_settings.smart_load, !!snap.deck_settings.snap_cue, !!snap.deck_settings.solo_fader, !!snap.deck_settings.phrase_call,
      document.querySelector(".deck .transport").dataset.transport, localStorage.getItem("selecta-setup-v1")]`),
    [
      preferred,
      preferred,
      false,
      preferred,
      preferred ? "snap" : "wide",
      "done",
    ],
  );
  assert.equal(await e("sent.length"), 0);
}
// Nothing starts or jumps before Play until a style with Live load is chosen.
async function skipped() {
  await customize();
  await e("jump('Skip setup')");
  await until("!document.querySelector('dialog[open]')");
  assert.deepEqual(
    await e(`[choices,sent,snap.deck_settings.smart_load,byId('autoplay').ariaPressed,
      document.querySelector(".deck .transport").dataset.transport,
      JSON.parse(localStorage["test.settings"]).values["load.mode"] ?? "default"]`),
    [[], [], false, "false", "wide", "default"],
  );
  // Autoplay needs Smart deck loading and turns it on.
  await click("[data-id=autoplay]");
  await until("byId('autoplay').ariaPressed==='true'");
  assert.deepEqual(await e("choices"), [["smart_load", true]]);
  await click("[data-id=autoplay]");
  await until("byId('autoplay').ariaPressed==='false'");
  assert.equal(await e("snap.deck_settings.smart_load"), true);
}
async function checkLargeText() {
  await size(1100, 720);
  await call("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-reduced-motion", value: "reduce" }],
  });
  await customize(125);
  await shot("setup-entry-large");
  await e("jump('Start wizard')");
  for (const n of [1, 2, 3, 4, 5]) {
    await setupPage(n);
    assert.equal(
      await e(
        "document.querySelector('.firstRun').getAnimations({subtree:true}).length",
      ),
      0,
    );
    if (n === 1 || n === 4)
      await shot(n === 1 ? "setup-buttons-large" : "setup-controller-large");
    await e(n === 5 ? "jump('Open decks')" : "jump('Continue')");
  }
  await until("!document.querySelector('dialog[open]')");
  assert.deepEqual(await e("[choices,sent]"), [[], []]);
  await call("Emulation.setEmulatedMedia", { features: [] });
}

async function deckButtons() {
  await press("Tab", "Tab", 9);
  await until("document.activeElement===byId('setup-wizard')");
  await press(" ", "Space", 32);
  await setupPage(1);
  await shot("setup-buttons");
  await press("Tab", "Tab", 9);
  await until("document.activeElement===byId('setup-deck-snap')");
  await click("[data-id=setup-deck-cue]");
  await until("byId('setup-deck-cue').ariaPressed==='true'");
  await checkTransport("setup-deck-cue", ".playRing.hold");
  await click("[data-id=setup-deck-snap]");
  await until("byId('setup-deck-snap').ariaPressed==='true'");
  await checkTransport("setup-deck-snap", ".smartSnapButton");
  assert.deepEqual(
    await e("choices"),
    [],
    "The screen button leaves controller CUE alone",
  );
  const copy = await e("document.querySelector('.setupPage').innerText");
  assert.match(copy, /Smart Snap.*cue/s);
  assert.match(copy, /CUE.*hold.*Release/s);
  assert.match(copy, /Sync.*tempo.*beats/s);
  assert.equal(
    await e(`(()=>{
      const [master,sync]=document.querySelectorAll(".setupSync span");
      const radius=node=>getComputedStyle(node).borderRadius;
      return radius(master)===radius(document.querySelector(".deck .tempoMaster")) &&
        radius(sync)===radius(document.querySelector(".deck .follow"));
    })()`),
    true,
    "The tempo controls match the desk",
  );
  await checkLargeWindow(1, "setup");
  await size(1100, 720);
  await setupLayout(1);
  await shot("setup-small");
}
async function loading() {
  await e("jump('Continue')");
  await setupPage(2);
  await until(
    "document.querySelector('.setupLiveLoad button').ariaPressed==='false' && !!document.querySelector('[aria-label=\"Track loading\"]')",
  );
  await shot("setup-paused");
  await press("Tab", "Tab", 9);
  await until("document.activeElement?.matches('.setupLiveLoad button')");
  await press(" ", "Space", 32);
  await until(
    "document.querySelector('.setupLiveLoad button').ariaPressed==='true'",
  );
  await shot("setup-loading");
  await e(`(()=>{
    const select=document.querySelector('[aria-label="Track start point"]');
    select.value='drop';
    select.dispatchEvent(new Event("change",{bubbles:true}));
  })()`);
  await until(`(()=>{
    const x=selector=>document.querySelector(".setupLoading "+selector).getBoundingClientRect().left;
    return x(".setupMarker")===x(".setupDrop");
  })()`);
  await click(".setupPage .check input");
  await until(
    "document.querySelector('.setupLoading strong').innerText.includes('muted')",
  );
  await click(".setupPage .check input");
  await until(
    "document.querySelector('.setupLoading strong').innerText.includes('sync')",
  );
}
async function firstTrack() {
  await e("jump('Continue')");
  await setupPage(3);
  await shot("setup-first-track");
  await until(
    "byId('setup-autoplay').disabled && !byId('setup-smart-load').checked",
  );
  await click("[data-id=setup-smart-load]");
  await until(
    "!byId('setup-autoplay').checked && !byId('setup-autoplay').disabled",
  );
  await click("[data-id=setup-autoplay]");
  await until("byId('setup-autoplay').checked");
  await click("[data-id=setup-zero]");
  await click("[data-id=setup-fader]");
  await until("byId('setup-zero').checked && !!snap.deck_settings.solo_fader");
}
async function controller() {
  await e("jump('Continue')");
  await setupPage(4);
  await checkTransport("setup-snap-cue", ".playRing.hold");
  await checkTransport("setup-preview-cue", ".playRing.hold");
  await press("Tab", "Tab", 9);
  await until("document.activeElement===byId('setup-snap-cue')");
  await press(" ", "Space", 32);
  await until(
    "byId('setup-snap-cue').ariaPressed==='true' && !!snap.deck_settings.snap_cue",
  );
  await shot("setup-controller");
  await press("Tab", "Tab", 9);
  await press(" ", "Space", 32);
  await until(
    "byId('setup-preview-cue').ariaPressed==='true' && !snap.deck_settings.snap_cue",
  );
  await shot("setup-preview");
  await e("jump('No controller? Skip this step')");
  await setupPage(5);
  await shot("setup-connections");
  assert.equal(
    await e(
      "document.querySelector('.setupControls .primary').innerText.trim()",
    ),
    "Open decks",
  );
}
async function backThroughWizard() {
  for (const n of [4, 3, 2, 1]) {
    await e("jump('Back')");
    await setupPage(n);
    if (n === 4)
      assert.equal(await e("byId('setup-preview-cue').ariaPressed"), "true");
    if (n === 3)
      assert.deepEqual(
        await e("[byId('setup-zero').checked,byId('setup-fader').checked]"),
        [true, true],
      );
  }
  assert.equal(await e("byId('setup-deck-snap').ariaPressed"), "true");
  await e("jump('Back')");
  await setupEntry();
  await e("jump('Skip setup')");
  await until(
    "!document.querySelector('dialog[open]') && byId('autoplay').ariaPressed==='true'",
  );
}
try {
  await install(code);
  await skipped();
  await express("classic", false);
  await express("selecta", true);
  await customize();
  await shot("setup");
  await checkLargeWindow("entry", "setup-entry");
  await size(1440, 900);
  await deckButtons();
  await loading();
  await firstTrack();
  await controller();
  await backThroughWizard();
  await press("f", "KeyF", 70, 2);
  await until("document.activeElement===byId('quick-find')");
  const top = await e("byId('quick-find').getBoundingClientRect().top");
  await call("Input.insertText", {
    text: "start the first song when I double-click",
  });
  await until("flag('load.practicePlay')==='true'");
  assert.equal(await e("byId('quick-find').getBoundingClientRect().top"), top);
  assert.deepEqual(
    await e(`(()=>{
    const grid=document.getElementById("quick-results"), actions=document.querySelector(".quickActions");
    const style=getComputedStyle(actions), area=actions.getBoundingClientRect();
    return [grid.clientHeight===grid.scrollHeight,
      grid.lastElementChild.getBoundingClientRect().bottom===grid.getBoundingClientRect().bottom,
      style.borderTopWidth,style.backgroundColor,
      area.height>=actions.querySelector("button").getBoundingClientRect().height];
  })()`),
    [true, true, "0px", "rgba(0, 0, 0, 0)", true],
  );
  await shot("autoplay");
  await press("Tab", "Tab", 9);
  await until("document.activeElement===quick('load.practicePlay')");
  await press(" ", "Space", 32);
  await until(
    "flag('load.practicePlay')==='false'&& byId('autoplay').ariaPressed==='false'",
  );
  assert.equal(
    await e("document.activeElement===quick('load.practicePlay')"),
    true,
  );
  await press("f", "KeyF", 70, 2);
  await until(
    "document.activeElement===byId('quick-find') && document.activeElement.selectionStart===0",
  );
  await call("Input.insertText", { text: "stop playing automatically" });
  await until("flag('load.practicePlay')==='false'");
  await close();
  await navigate("library=40");
  await until("!!window.byId && byId('autoplay')?.ariaPressed==='false'");
  await search("autopaly");
  await until("flag('load.practicePlay')==='false'");
  await click('[data-id="quick-toggle-load.practicePlay"]');
  await until("flag('load.practicePlay')==='true'");
  await close();
  await search("jump to drops with cue buttons");
  await until("flag('stop_sections')==='true'");
  await click('[data-id="quick-toggle-stop_sections"]');
  assert.deepEqual(await e("choices"), [["stop_sections", false]]);
  await until("flag('stop_sections')==='false'");
  await close();
  await search("full volume on load");
  await until("!!quick('solo_fader')");
  const raised = await e("flag('solo_fader')==='true'");
  await click('[data-id="quick-toggle-solo_fader"]');
  await until("flag('solo_fader')==='" + !raised + "'");
  assert.deepEqual(await e("choices.at(-1)"), ["solo_fader", !raised]);
  await close();
  await search("make the deck waves taller");
  const h = "byId('quick-control-view.overviewHeight')";
  await until("!!" + h);
  await press("Tab", "Tab", 9);
  await until("document.activeElement===" + h);
  await key("ArrowLeft");
  await until(h + ".value==='26'");
  await shot("height");
  await close();
  await search("more songs on screen");
  await until("flag('view.dense')==='true'");
  await click('[data-id="quick-toggle-view.dense"]');
  await until("flag('view.dense')==='false'");
  await close();
  assert.equal(await e("sent.length"), 0);
  await checkLargeText();
  console.log(
    "Both setups, controller override, Ctrl+K with keyboard and mouse, reload, deck settings, sliders and layout passed.",
  );
} finally {
  await dispose();
}
