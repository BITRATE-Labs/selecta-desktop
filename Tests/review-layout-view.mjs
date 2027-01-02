// Review shows the desk the DJ already uses, in every transport style, until
// something is chosen in review itself.
import assert from "node:assert/strict";
import console from "node:console";
import { setTimeout as delay } from "node:timers/promises";
import { mock } from "./fake-desk.mjs";
import { openDesk } from "./view-fixture.mjs";

const { install, navigate, until, e, shot, size, dispose, edge } =
  await openDesk("review-layout");
const fixture =
  `
if(!sessionStorage.seeded){
 sessionStorage.seeded=1;localStorage.clear();
 const a=new URLSearchParams(location.search),at="@"+a.get("preset")+"."+a.get("view");
 const own=Object.fromEntries(Object.entries({transport:a.get("transport"),pads:a.has("pads"),pitch:true,
  sync:!a.has("bare"),eq:!a.has("bare"),times:"remaining",colorA:"Rose",mixerWidth:430}).map(([k,v])=>["view."+k+at,v]));
 localStorage.setItem("test.settings",JSON.stringify({version:"1",defaults:{},
  about:{from:null,shown:"1",done:[],by:{},touched:[],seen:{},told:[]},
  values:{...own,"labs.deckPresentation":a.has("mapped"),...JSON.parse(a.get("chosen")||"{}")}}));
 const book="selecta-desktop.desk.2",preset=a.get("preset");
 localStorage.setItem(book+".preset",preset);
 localStorage.setItem(book+(preset==="keyboard"?"":"."+preset)+".mode",a.get("view"));
 localStorage.setItem(book+".review.mode",a.get("saved")??"stack");
}
` +
  mock +
  `
window.q=s=>document.querySelector(s);
window.item=name=>q('[data-id="'+name+'"]');
if(ask.has("mapped"))snap.midi_targets="abcd".split("").flatMap(d=>["fader","trim","low","mid","high","pitch"].map(k=>d+"."+k));
const hz=48000,name="take-1770700000000-beef",used=+(ask.get("used")??2);
const take={name,info:{frames:600*hz,actor:"solo",replay:true,wav:true,started:1770700000000},
 passages:Array.from({length:used},(_,i)=>({side:i,id:id(i),start:i*80*hz,end:(i*80+100)*hz,bars:52})),
 events:[{seq:0,at:0,who:"solo",change:{op:"fader",value:1,side:0}}],moments:[],favorite:null,folder:"Takes",complete:true};
const native=window.__TAURI_INTERNALS__.invoke;
window.__TAURI_INTERNALS__.invoke=async(cmd,args)=>{
 const req=args?.req;
 if(cmd==="request"){
  if(req.cmd==="takes")return [take];
  if(req.cmd==="recordings"&&req.action==="passages")return take;
  if(req.cmd==="review"){
   snap.review={key:name,cursor:0,seeks:0,playing:false,inspect:{sound:snap.view.board,displayed:null,row:snap.view,last:take.events[0]}};
   snap.token++;return take;
  }
  if(req.cmd==="offline"){delete snap.review;snap.token++;return null}
 }
 return native(cmd,args);
};
// What can be seen and where the style puts it, without the live state.
window.controls=()=>[...document.querySelectorAll(".deck :is(button,input,select,output),.mixer :is(button,input,output)")]
 .filter(n=>n.checkVisibility())
 .map(n=>n.closest("section").className.split(" ").slice(0,2).join(" ")+" "+(n.dataset.id||n.ariaLabel||n.dataset.midi||n.className||n.tagName)).sort();
window.saved=()=>JSON.parse(localStorage.getItem("test.settings")).values;
`;
async function press(key) {
  await until(`!!item("${key}")&&!item("${key}").disabled`);
  await e(`item("${key}").click()`);
}
async function open(query) {
  await navigate("about");
  await e("sessionStorage.clear()");
  await navigate(query);
  await until(
    `location.search===${JSON.stringify("?" + query)}&&!!window.item`,
  );
  await until('!!q(".deck .play,.deck [data-id^=play]")||!!q(".deck button")');
  await delay(250);
}
async function review() {
  await press("takes");
  await press("open-take-1770700000000-beef");
  await until('!!q("main.reviewMode .timeline")');
  await delay(250);
}
const style =
  '[q("main").style.getPropertyValue("--a"),q("main").style.getPropertyValue("--mixer-w"),q("main").className.includes("stacking")]';
try {
  await install(fixture);
  await size(1680, 1000);
  for (const transport of ["snap", "minimal", "wide"])
    for (const decks of [2, 4]) {
      const view = decks === 2 ? "mix" : "stack";
      const label = transport + "-" + decks;
      await open(
        `library=45&preset=keyboard&transport=${transport}&decks=${decks}&view=${view}`,
      );
      const desk = await e("controls()"),
        look = await e(style);
      await shot(label + "-desk");
      await review();
      await shot(label + "-review");
      console.log(label, desk.length);
      assert.deepEqual(desk, await e("controls()"));
      assert.deepEqual(await e(style), look);
    }
  // The smallest desk of review keeps every control of a channel in its strip.
  await size(1366, 768);
  for (const text of [100, 150]) {
    await open(
      `preset=keyboard&transport=snap&decks=2&view=stack&text=${text}`,
    );
    await review();
    await shot("small-review-" + text);
    const [past, travel] = await e(`(()=>{
      const box=s=>q(s).getBoundingClientRect();
      return [box(".channel .assign").bottom-box(".mixerColumns").bottom,box(".channelGain .track").height];
    })()`);
    console.log("small", text, past, travel);
    assert.ok(past <= 0 && travel >= 28, `${text}: ${past}, ${travel}`);
  }
  await size(1680, 1000);
  // A big window gives review the larger desk too.
  await size(2560, 1440);
  await open(
    "preset=controller&transport=minimal&decks=4&view=stack&pads&bare",
  );
  const big = await e("controls()");
  await shot("controller-desk");
  await review();
  await shot("controller-review");
  assert.deepEqual(big, await e("controls()"));
  await size(1680, 1000);

  // Every deck of the recording shows, also before it loads.
  await open("preset=keyboard&transport=snap&decks=2&view=mix&used=6");
  assert.equal(await e('q("main").dataset.decks'), "2");
  await review();
  await until('q("main").dataset.decks==="6"');
  await shot("six-used");

  // A choice made in review stays there, and Reset brings the desk back.
  await open("library=45&preset=controller&transport=minimal&decks=4&view=mix");
  await review();
  assert.equal(await e('q("main").classList.contains("mix")'), true);
  await e('q(".layoutButton,[data-id=viewPrefs]").click()');
  await until('!!item("pref-pads")');
  assert.equal(await e('!!item("reset-view.pads@review.mix")'), false);
  assert.equal(await e('item("transport-style").value'), "minimal");
  await press("pref-pads");
  await until('saved()["view.pads@review.mix"]===true');
  assert.equal(await e('saved()["view.pads@controller.mix"]'), false);
  await e(
    `{const f=item("transport-style");f.value="wide";f.dispatchEvent(new Event("change",{bubbles:true}))}`,
  );
  await until('saved()["view.transport@review.mix"]==="wide"');
  await until('!!item("reset-view.pads@review.mix")');
  await shot("layout-panel");
  await press("reset-view.pads@review.mix");
  await until('!item("pref-pads").checked');
  // Reset Review brings back the desk in every view, from any of them.
  const mode = 'localStorage["selecta-desktop.desk.2.review.mode"]';
  await press("view-browse");
  await until(mode + '==="own browse"');
  await press("pref-pads");
  await until('saved()["view.pads@review.browse"]!==undefined');
  await e('q(".prefsEnd [aria-pressed]").click()');
  await until('saved()["view.locked@review"]===true');
  assert.match(await e('item("resetView").innerText'), /Reset Review/);
  await press("resetView");
  await until('q("main").classList.contains("mix")');
  await until('item("transport-style").value==="minimal"');
  assert.equal(await e(mode), "");
  assert.equal(
    await e('Object.keys(saved()).some(k=>k.includes("@review"))'),
    false,
  );
  // The view works the same way.
  await press("view-stack");
  await until(mode + '==="own stack"');
  await press("view-mix");
  await until(mode + '===""');
  await press("leave-review");
  await until('!q("main.reviewMode")');
  assert.equal(await e('q("main").classList.contains("mix")'), true);

  // What was chosen in review before stays.
  const chosen = encodeURIComponent('{"view.pads@review.browse":true}');
  await open(
    `preset=keyboard&transport=snap&decks=2&view=mix&saved=browse&chosen=${chosen}`,
  );
  await review();
  assert.equal(await e('q("main").classList.contains("browse")'), true);
  assert.equal(await e('saved()["view.pads@review.browse"]'), true);
  // The tempo fader of the layout stays while a controller has it too.
  await size(1680, 1000);
  await open(
    "library=45&preset=keyboard&transport=snap&decks=2&view=mix&mapped",
  );
  await shot("mapped-auto");
  const faders = 'document.querySelectorAll(".deckRow>:not(.deckBody)").length';
  assert.equal(await e(faders), 2);
  // Hidden in the layout, it shows on the decks no controller covers.
  const hidden = encodeURIComponent(
    '{"view.pitch@controller.stack":false,"labs.deckPresentation":true}',
  );
  const extra = `library=45&preset=controller&transport=snap&decks=4&view=stack&chosen=${hidden}`;
  await open(extra);
  await shot("unmapped-auto");
  assert.equal(await e(faders), 4);
  await open(extra + "&mapped");
  assert.equal(await e(faders), 0);
  assert.deepEqual(edge.logs, []);
} finally {
  await dispose();
}
