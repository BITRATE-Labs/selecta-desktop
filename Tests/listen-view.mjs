// End-to-end listener rendering with an isolated room and no sound device.
import assert from "node:assert/strict";
import console from "node:console";
import { setTimeout as delay } from "node:timers/promises";
import { openDesk } from "./view-fixture.mjs";
import { mock } from "./fake-desk.mjs";
import { build } from "vite";
import { join } from "node:path";

// The website offers the compact listener. Expose the simulated bridge under
// its own name so the app never mistakes the listener for an installed desk.
async function browserDesk(dir) {
  const outDir = join(dir, "site");
  await build({
    define: { "window.__TAURI_INTERNALS__": "window.testDesk" },
    build: { outDir },
    logLevel: "error",
  });
  return outDir;
}

const { install, navigate, size, shot, e, until, dispose, edge, key } =
  await openDesk("listen-view", undefined, browserDesk);
const scene =
  mock +
  `
{
 const raw=__TAURI_INTERNALS__.invoke;
 const levels=snap.view.levels;
 joinRoom();
 snap.room.group.settings.listing="Night Shift";
 snap.room.group.settings.reactions=true;
 snap.room.group.settings.requests=true;
 snap.room.group.people[0].access="listener";
 snap.room.group.people[1].access="owner";
 snap.view.board.decks.forEach(d=>d.owner="dj-2");
 localStorage.setItem("selecta-listen-view","simple");
 const emit=()=>{snap.token++;dispatchEvent(new Event("desk-changed"))};
 let start=performance.now();
 window.mix=(values)=>{
    levels.master=Math.max(0,...values);
    snap.view.board.decks.forEach((d,i)=>{
      d.playing=i<values.length;
      d.pos=48000*[73,36,180,115,0,0,0,0][i];
      levels["abcdefgh"[i]]=values[i]||0;
    });
    emit();
 };
 window.countPictures=0;
 window.mix([.7,0]);
 songs[1].title="Long Way Home (Extended Club Mix)";
 songs[1].artist="Test artist with a very long name";
 catalog.private_tracks=[songs[2].id];
 songs[2].title="Must never appear";
 window.bounds=()=>{
    const root=document.querySelector(".listenPage");
    const issue=[...root.querySelectorAll(".listenTrack, .listenTrackHead, .listenStrip, .listenerTools, .listenerDetails, .listenerActions")].find(x=>x.scrollWidth>x.clientWidth+1);
    const rail=document.querySelector(".listenReactions").getBoundingClientRect();
    const box=document.querySelector(".listenWaves").getBoundingClientRect();
    return [root.scrollWidth-root.clientWidth, issue?.className??"",rail.top>=box.bottom-1];
 };
 window.rail=()=>document.querySelector(".listenElapsed")?.textContent;
 const fill=CanvasRenderingContext2D.prototype.fillRect;
 window.draws=0;
 CanvasRenderingContext2D.prototype.fillRect=function(...args){
   if(this.canvas.closest(".listenStrip")) window.draws++;
   return fill.apply(this,args)
 };
 __TAURI_INTERNALS__.invoke=async(cmd,a)=>{
   if(cmd==="waveform"){
     countPictures++;
     const pixels=fixtureWave(a?.id);
     const bytes=new Uint8Array(pixels);
     for(let i=0;i<45000;i++){
       const value=[.15,.3,.7,.98,.97,.47,.31,.69,.99,.9,.6,.32][Math.floor(i/3750)];
       for(let j=0;j<4;j++) bytes[i*4+j]*=value;
     }
     return pixels;
   }
   if(cmd!=="transport_view")return raw(cmd,a);
   const at=Math.round((performance.now()-start)*48);
   return {at,levels,decks:snap.view.board.decks.map(d=>({
     id:d.id,rev:d.rev,pos:d.pos+at,speed:d.playing?1:0,remaining:0,loop_in:0,loop_out:0,starts:d.starts
   }))};
 };
 window.testDesk=window.__TAURI_INTERNALS__;
 delete window.__TAURI_INTERNALS__;
}`;

const tracks = 'document.querySelectorAll(".listenTrack").length';
async function readMix(n) {
  await until(tracks + "===" + n);
  await until(
    '[...document.querySelectorAll(".listenTrack")].every(t=>+t.style.opacity>.98)',
  );
  await delay(120);
  assert.deepEqual(await e("bounds()"), [0, "", true]);
}
try {
  await install(scene);
  await size(1280, 800);
  await navigate("library=5");
  await readMix(1);
  await until("draws>0 && rail()?.startsWith('1:')");
  const initial = await e("[draws,rail()]");
  await shot("one");
  await until("rail()!==" + JSON.stringify(initial[1]));
  assert.equal(
    await e("draws"),
    initial[0],
    "the clock must not repaint the picture",
  );
  assert.equal(
    await e('document.querySelectorAll(".listenWaves .reactions").length'),
    0,
  );
  await e("mix([.65,.12])");
  await readMix(2);
  await shot("blend");
  assert.equal(
    await e('document.querySelectorAll(".listenDuration")[1].textContent'),
    "5:00",
  );
  for (const width of [590, 390, 320]) {
    await size(width, 800);
    await readMix(2);
    if (width === 390) await shot("phone");
  }
  await e("mix([.6,.33,.4,.16])");
  await readMix(4);
  const text = await e('document.querySelector(".listenWaves").textContent');
  assert.ok(
    text.includes("Secret song") && !text.includes("Must never appear"),
  );
  await shot("four");
  await e(`window.kept = document.querySelector(".listenStrip canvas");
    document.querySelector('[data-id=track-details]').click()`);
  await until('document.querySelectorAll(".listenerDetails li").length === 4');
  assert.ok(
    await e(`document.querySelector(".listenerDetails").textContent.includes("Secret song") &&
    !document.querySelector(".listenPage").textContent.includes("Must never appear")`),
  );
  assert.deepEqual(await e("bounds()"), [0, "", true]);
  await e(`const react = document.querySelector('[data-id=listen-react]');
    react.scrollIntoView({block:"center"}); react.click()`);
  await until(
    'document.querySelector(".listenerPicker:popover-open")?.style.top',
  );
  assert.ok(
    await e(`(() => {
    const picker=document.querySelector(".listenerPicker");
    const r=picker.getBoundingClientRect();
    return picker.querySelectorAll("button").length===6 && r.left>=0 && r.right<=innerWidth && r.top>=0 && r.bottom<=innerHeight;
  })()`),
  );
  await shot("reactions");
  await key("Escape", "Escape");
  await until('!document.querySelector(".listenerPicker:popover-open")');
  await e("snap.room.group.settings.deck_reactions=true; mix([.6,.33,.4,.16])");
  await until('!!document.querySelector("[data-id=react-deck-2]")');
  await shot("deck-reactions");
  await e(
    'document.querySelector("[data-id=react-deck-2]").scrollIntoView({block:"center"});document.querySelector("[data-id=react-deck-2]").click()',
  );
  await until(
    '!!document.querySelector(".listenerPicker:popover-open [data-id=react-fire]")',
  );
  assert.ok(
    await e(
      '!document.querySelector(".listenerPicker").outerHTML.includes("Must never appear")',
    ),
  );
  await shot("private-reaction");
  await key("Escape", "Escape");
  await until('!document.querySelector(".listenerPicker:popover-open")');
  await e(
    'snap.room.group.reactions.push({id:4,role:"dj-2",kind:"heart",deck:{side:2,id:snap.view.board.decks[2].id,rev:snap.view.board.decks[2].rev}});mix([.6,.33,.4,.16])',
  );
  await until('!!document.querySelector(".listenReactions [data-targeted]")');
  assert.ok(
    await e(
      '(()=>{const bubble=document.querySelector(".listenReactions [data-targeted]");const r=bubble.getBoundingClientRect(), rail=bubble.parentElement.getBoundingClientRect();return r.left>=rail.left&&r.right<=rail.right&&r.height<20&&bubble.textContent.startsWith("3 ")})()',
    ),
    "The compact player keeps the deck number and emoji together",
  );
  assert.ok(await e('kept===document.querySelector(".listenStrip canvas")'));
  await size(1366, 768);
  await readMix(4);
  await shot("wide");
  await e("mix([])");
  // Heard holds the last titles through a four-second break.
  await delay(3600);
  await until(tracks + "===0");
  await until(
    'document.querySelector(".listenNote")?.textContent==="Waiting for music"',
  );
  await shot("idle");
  await e('document.querySelector("[data-id=dj-view]").click()');
  await until('!!document.querySelector(".mixer")');
  assert.deepEqual(edge.logs, []);
  console.log(
    "Listener view and private track passed",
    initial[0],
    "draw calls at start",
  );
} finally {
  await dispose();
}
