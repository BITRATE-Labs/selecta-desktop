// The deck view behind every listening link, at the sizes people open it.
// Usage: node Tests/viewer-view.mjs [png folder]
import assert from "node:assert/strict";
import console from "node:console";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { build } from "vite";
import { publicCode } from "../src/room-link.ts";
import { mock } from "./fake-desk.mjs";
import { openDesk, waitForDesk } from "./view-fixture.mjs";

// The website: no installed app.
async function website(dir) {
  const outDir = join(dir, "site");
  await build({
    define: { "window.__TAURI_INTERNALS__": "window.testDesk" },
    build: { outDir },
    logLevel: "error",
  });
  return outDir;
}

const { install, navigate, size, shot, e, dispose, edge } = await openDesk(
  "viewer-view",
  undefined,
  website,
);
const until = waitForDesk(edge, { log: true });
const scene =
  mock +
  `
{
 const raw=__TAURI_INTERNALS__.invoke;
 window.selectaUnavailable=()=>"Not on the website";
 const solo=snap.room;
 joinRoom();
 const joined=snap.room;
 snap.room=solo;
 const group=joined.group, board=snap.view.board, levels=snap.view.levels;
 Object.assign(group.settings,{listing:"Night Shift",reactions:true,deck_reactions:true,requests:true});
 group.people[0].access="listener";
 group.people[1].access="owner";
 group.people.push({...group.people[1],role:"dj-3",name:"Second DJ",access:"member"});
 const empty=board.decks[7].id, held=board.decks.map(d=>d.id);
 songs[0].title="Long Way Home (Extended Club Mix)";
 songs[0].artist="Test artist with a long name";
 songs[2].title="Secret song";songs[2].artist="";
 window.scene=(loaded,playing)=>{
   board.decks.forEach((d,i)=>{
     const on=i<loaded;
     Object.assign(d,{id:on?held[i]:empty,length:on?48000*300:0,owner:on?["dj-2","dj-3"][i%2]:null,
       playing:i<playing,sync:i===1,fader:[.9,.55,0,0][i]??0,low:[1,.2,1,1][i]??1,high:[1,1.4,.6,1][i]??1,color:[0,.4,0,0][i]??0});
     const v=i<playing?.6:0;
     levels["abcdefgh"[i]]=v;levels.pre_fader[i]=v;levels.pre_rms[i]=v*.6;
   });
   if(loaded>0)Object.assign(board.decks[0],{loop_in:48000*41,loop_out:48000*41+4*60*48000/174});
   levels.master=playing?.7:0;
   snap.token++;dispatchEvent(new Event("desk-changed"));
 };
 let seq=0;
 window.point=(p)=>{
   group.pointers=p&&[{role:"dj-2",pulse:p.click?++seq:0,seq:++seq,...p},{role:"dj-1",pulse:0,seq,places:[[0,500,500]],x:0,y:0,target:1}];
   snap.token++;dispatchEvent(new Event("desk-changed"));
 };
 window.scene(2,2);
 const start=performance.now();
 __TAURI_INTERNALS__.invoke=async(cmd,a)=>{
   if(a?.req?.cmd==="public_rooms")return [{name:"Night Shift",room:"1".repeat(64),invite:"listen/fixture"}];
   if(a?.req?.cmd==="join"){snap.room=joined;snap.token++;dispatchEvent(new Event("desk-changed"));return null;}
   if(a?.req?.cmd==="offline")return null;
   if(cmd!=="transport_view")return raw(cmd,a);
   const at=Math.round((performance.now()-start)*48);
   return {at,levels,decks:board.decks.map(d=>({id:d.id,rev:d.rev,pos:d.pos+(d.playing?at:0),speed:d.playing?1:0,remaining:0,loop_in:0,loop_out:0,starts:d.starts}))};
 };
 // What sticks out of the window or its panel, and what overlaps.
 window.faults=()=>{
   const found=[], box=(x)=>x.getBoundingClientRect();
   const all=(q)=>[...document.querySelectorAll(q)].filter(x=>x.checkVisibility());
   for(const x of all(".viewerTop,.viewerActions,.viewerDeck,.viewerMixer,.viewerTop button,.viewerActions button")){
     const r=box(x);
     if(r.left<-1||r.top<-1||r.right>innerWidth+1||r.bottom>innerHeight+1)found.push("outside "+x.className);
   }
   for(const x of all(".viewerTop,.viewerActions,.viewerDeck>header,.viewerControls,.viewerMixer"))
     if(x.scrollWidth>x.clientWidth+1||x.scrollHeight>x.clientHeight+2)found.push("clipped "+(x.className||x.tagName)+" "+[x.scrollWidth,x.clientWidth,x.scrollHeight,x.clientHeight]);
   const parts=all(".viewerTop,.viewerActions,.viewerDeck,.viewerMixer");
   for(const [i,a] of parts.entries())for(const b of parts.slice(i+1)){
     const p=box(a),q=box(b);
     if(Math.min(p.right,q.right)-Math.max(p.left,q.left)>1&&Math.min(p.bottom,q.bottom)-Math.max(p.top,q.top)>1)found.push(a.className+" over "+b.className);
   }
   for(const x of all(".viewerDeck .wave.detail"))if(box(x).height<24)found.push("thin wave "+box(x).height);
   return found;
 };
 // The share of the window that music and mixer use.
 window.used=()=>[...document.querySelectorAll(".viewerDeck,.viewerMixer")].reduce((n,x)=>{const r=x.getBoundingClientRect();return n+r.width*r.height},0)/innerWidth/innerHeight;
 window.testDesk=window.__TAURI_INTERNALS__;
 delete window.__TAURI_INTERNALS__;
}`;

const code = publicCode("1".repeat(64));
const sizes = [
  [390, 844],
  [844, 390],
  [820, 1180],
  [1366, 768],
  [1920, 1080],
  [2560, 1440],
  [3840, 2160],
];
const count = (selector) =>
  `document.querySelectorAll(${JSON.stringify(selector)}).length`;
try {
  await install(scene);
  await size(390, 844);
  await navigate("library=5#join=" + code);
  await until(count("[data-id=watch-live]:enabled") + "===1");
  await until(count(".viewerDeck") + "===2");
  await shot("welcome");
  await e(`document.querySelector("[data-id=watch-live]").click()`);
  await until(count("dialog[open]") + "===0");
  assert.equal(
    await e(
      count(".crate,.cloudLibrary,.library,footer,.menuBar,input[type=search]"),
    ),
    0,
    "a viewer has no library",
  );
  for (const [width, height] of sizes) {
    await size(width, height);
    for (const [loaded, playing] of [
      [2, 2],
      [1, 1],
      [4, 3],
    ]) {
      await e(`scene(${loaded},${playing})`);
      await until(count(".viewerDeck") + "===" + loaded);
      await delay(350);
      const name = [width, height, loaded].join("-");
      await shot(name);
      assert.deepEqual(await e("faults()"), [], name);
      assert.ok((await e("used()")) > 0.72, name + " leaves room unused");
    }
  }

  // Four loaded, three playing: the waiting one gives its room away.
  await size(1920, 1080);
  const [playing, waiting] = await e(
    `[...document.querySelectorAll(".viewerDeck")].slice(2).map(x=>x.clientHeight)`,
  );
  assert.ok(playing > waiting * 1.3);

  // The DJ's cursor lands on the same control, and leaves with the decks.
  await e("scene(2,2)");
  await until(count(".viewerDeck") + "===2");
  await delay(300);
  await e(`window.control=(t)=>{let n=2166136261;for(const c of t)n=Math.imul(n^c.charCodeAt(0),16777619);return n>>>0};
    point({target:control("b.fader"),x:500,y:500,click:true,places:[[control("b.fader"),500,500],[control("channel1"),1,1],[0,10,10]]})`);
  await until(count(".friendPointer") + "===1");
  await delay(500);
  await shot("cursor");
  const [dx, dy] =
    await e(`(()=>{const p=document.querySelector(".friendPointer").getBoundingClientRect(),
      r=document.querySelector('[data-midi="b.fader"]').getBoundingClientRect();
      return [p.x-r.x-r.width/2,p.y-r.y-r.height/2]})()`);
  assert.ok(Math.hypot(dx, dy) < 3, "off by " + [dx, dy]);
  await e(
    `point({target:0,x:0,y:0,click:false,places:[[control("library-0"),500,500],[0,300,900]]})`,
  );
  await until(
    `getComputedStyle(document.querySelector(".friendPointer")).opacity==="0"`,
  );

  // Every step is drawn, also while the decks are parked.
  await e("scene(2,0)");
  await delay(300);
  for (let x = 1; x < 9; x++)
    assert.ok(
      await e(`(async()=>{
        const at=()=>document.querySelector(".friendPointer").style.transform, was=at();
        point({target:0,x:0,y:0,click:false,places:[[control("channel1"),${x * 100},500],[0,1,1]]});
        for(const end=performance.now()+400;performance.now()<end;await new Promise(requestAnimationFrame))if(at()!==was)return true;
      })()`),
      "pointer step " + x + " waits",
    );

  await e("scene(0,0)");
  await until(count(".viewerEmpty") + "===1");
  await shot("empty");

  await e(`scene(2,2);document.querySelector("[data-id=simple-view]").click()`);
  await until(count(".listenPage") + "===1");
  await e(`document.querySelector("[data-id=track-details]").click()`);
  await until(count("[data-id=dj-view]") + "===1");
  await e(`document.querySelector("[data-id=dj-view]").click()`);
  await until(count(".viewerDeck") + "===2");
  assert.deepEqual(edge.logs, []);
  console.log("Viewer decks passed at", sizes.length, "sizes");
} finally {
  await dispose();
}
