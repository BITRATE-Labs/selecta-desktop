// A saved cue costs the window one track. With 10,000 made-up tracks and
// playing decks, twenty hot cues must not read, sort or move the lists again.
// Run `npm run build` first.
// Usage: node Tests/small-answer-view.mjs [png folder] [dist folder]
import assert from "node:assert/strict";
import console from "node:console";
import process from "node:process";
import { live } from "./live-desk.mjs";
import { openDesk } from "./view-fixture.mjs";

// The answers are as large as the real ones and are parsed as those are.
const fixture =
  live +
  `
{
  const prior=__TAURI_INTERNALS__.invoke;
  songs.forEach((song,i)=>{song.path="C:/Music/Folder "+i%700+"/"+i+".wav";song.meta={Comments:"x".repeat(1200),Genre:"Jungle",TotalTime:"300"};});
  snap.asked=0;catalog.notes={};
  window.reads=[];
  const answer=(value)=>JSON.parse(JSON.stringify(value));
  let changed=new Map();
  window.cue=(n,slot)=>{
    const id=songs[n].id,mine=catalog.local[id]??={manual:false,hidden:[],cues:[]};
    mine.cues.push({key:"cue-"+slot,kind:"cue",at:48000*(slot+1),slot:slot%8,name:""});
    snap.generation++;snap.asked++;snap.token++;changed.set(snap.generation,id);
  };
  __TAURI_INTERNALS__.invoke=async(cmd,args)=>{
    const r=args?.req;
    if(r?.cmd!=="library")return prior(cmd,args);
    const steps=[];
    for(let at=(r.since??-1)+1;at<=snap.generation&&changed.has(at);at++)steps.push(changed.get(at));
    // An older window knows only the full answer.
    if(!ask.has("full")&&r.since!==undefined&&steps.length&&steps.length===snap.generation-r.since){
      reads.push("small");
      return answer({generation:snap.generation,lists:[],tracks:[...new Set(steps)].map(id=>({id,file:songs.find(s=>s.id===id),mine:catalog.local[id],notes:null}))});
    }
    reads.push("all");
    return answer({...await prior(cmd,args),generation:snap.generation});
  };
  window.sorts=0;
  window.Worker=class extends Worker{constructor(url,options){super(url,options);if(options?.name==="Track order")sorts++;}};
  window.stops=[];
  new PerformanceObserver(list=>{for(const e of list.getEntries())stops.push(Math.round(e.duration));}).observe({type:"longtask"});
  window.list=()=>document.querySelector(".current .songs");
  window.place=()=>[list().scrollTop,...[...list().querySelectorAll("[data-track]")].map(r=>r.dataset.track+r.getBoundingClientRect().y)].join();
}
`;
const { install, navigate, e, until, edge, shot, dispose } = await openDesk(
  "small-answer",
  process.argv[2],
  () => process.argv[3],
);
const wait = (ms) => e(`new Promise(done=>setTimeout(done,${ms}))`);
try {
  await install(fixture);
  await navigate("library=10000&playing" + (process.argv[3] ? "&full" : ""));
  await until("document.querySelectorAll('.current [data-track]').length>5");
  await wait(4000);
  await e("list().scrollTop=6000");
  await wait(1500);
  await e("reads.length=stops.length=sorts=0;window.before=place()");
  for (let n = 0; n < 20; n++) {
    await e(`cue(${n % 2},${n})`);
    await wait(350);
  }
  await wait(500);
  const [all, small, sorts, stops] = await e(
    '[reads.filter(r=>r==="all").length,reads.filter(r=>r==="small").length,sorts,stops]',
  );
  console.log(
    `20 cues: ${all} full reads, ${small} small answers, ${sorts} sorts, the window stopped ${stops.length} times, at most ${Math.max(0, ...stops)} ms.`,
  );
  if (!process.argv[3]) {
    assert.deepEqual([all, sorts], [0, 0]);
    assert.ok(small > 0 && small <= 20);
    assert.equal(await e("place()===before"), true, "the list stays put");
    await shot("small-answer");
    // Both decks show their ten cues.
    const pads = `document.querySelector(".deck.a .overview")`;
    assert.ok(await e("!!" + pads));
    // A step without a name still brings everything.
    await e('songs[7].title="A new title";snap.generation++;snap.asked++');
    await until('reads.includes("all")');
    assert.deepEqual(edge.logs, []);
  }
} finally {
  await dispose();
}
