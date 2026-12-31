// A track whose name was cleaned once never shows its original name again:
// not at start, nor while the library is read again, a linked source opens
// late, a drive goes away, a linked row becomes a file, a deck loads or a room
// is joined. Every frame is looked at.
// Usage: node Tests/steady-names-view.mjs [png folder] [dist folder]
import assert from "node:assert/strict";
import console from "node:console";
import process from "node:process";
import { setTimeout as delay } from "node:timers/promises";
import { mock } from "./fake-desk.mjs";
import { openDesk } from "./view-fixture.mjs";

// The original names repeat the artist, as those of many files do.
const fixture =
  mock +
  `
{
 songs.forEach((s,i)=>{
  s.artist="Test artist "+i%50;
  s.path="C:/Music/"+i+".wav";
  s.title="Test artist "+i%50+" - "+s.title;
  s.meta={Genre:"Jungle",TotalTime:"300"};
 });
 // A linked source that opens after the first library, and one of its rows
 // that becomes a file once it is played.
 const linked=Array.from({length:40},(_,i)=>({...songs[0],id:"rb:"+i,nativeRow:"rb:"+i,path:"D:/Linked/"+i+".wav",artist:"Test artist "+i,title:"Test artist "+i+" - Linked "+i}));
 const bound="ce".padEnd(64,"0");
 window.open=!ask.has("late");
 window.bindings={};
 const prior=__TAURI_INTERNALS__.invoke;
 __TAURI_INTERNALS__.invoke=async(cmd,args)=>{
  const answer=await prior(cmd,args);
  if(args?.req?.cmd!=="library")return answer;
  const rows=open?linked.map(s=>s.nativeRow in bindings?{...s,id:bound,nativeRow:undefined}:s):[];
  return structuredClone({...answer,generation:snap.generation,songs:[...songs,...rows],
   catalog:{...answer.catalog,native_ids:Object.fromEntries(Object.keys(bindings).map(k=>[k,{id:bound,stamp:"1"}]))}});
 };
 window.download=(n)=>songs.push({...songs[9],id:String(n).padEnd(64,"d"),path:"C:/Music/new "+n+".wav",artist:"Test artist 1",title:"Test artist 1 - 0 New "+n});
 window.bump=()=>{snap.generation++;snap.token++;};
 window.bind=()=>{bindings["rb:0"]=1;snap.view.board.decks[2]={...snap.view.board.decks[2],id:bound,rev:9};bump();};
 window.load=(side,i)=>{snap.view.board.decks[side]={...snap.view.board.decks[side],id:songs[i].id,rev:snap.view.board.decks[side].rev+1};snap.token++;};
 // The room names each deck's track by the tags of the file.
 window.cards=()=>{
  joinRoom();
  snap.room.group.decks=n8(i=>{
   const s=songs.find(s=>s.id===snap.view.board.decks[i].id);
   return i<2&&s?{id:s.id,title:s.title,artist:s.artist,key:s.key,frames:48000*300,cue:0,drop:0,focus:0,waiting:false,incomplete:false,failed:false,waiting_on:[],prepared:0,pages:0,source:"dj-1",available:[0,48000*300]}:null;
  });
  snap.token++;
 };
 // What is on the screen, at every frame.
 window.step="start";
 window.wrong={};
 window.shown=0;
 const names=".song .rowTitle, .song .cell.artist, .trackInfo h2, .waveName, .playlistMatch, .recommendFor";
 const look=()=>{
  for(const el of document.querySelectorAll(names)){
   const text=el.textContent;
   if(!text)continue;
   shown++;
   if(/Test artist \\d+ - /.test(text)){
    const at=(wrong[step]??={frames:0,first:text,where:el.className||el.tagName});
    if(at.last!==look.frame){at.last=look.frame;at.frames++;}
   }
  }
  look.frame=(look.frame??0)+1;
  requestAnimationFrame(look);
 };
 requestAnimationFrame(look);
}
`;

const desk = await openDesk(
  "steady-names",
  process.argv[2],
  () => process.argv[3],
);
const { install, navigate, e, until, shot, edge } = desk;
const step = async (name, run) => {
  await e(`window.step=${JSON.stringify(name)};${run}`);
  await delay(2500);
  // Names were there to look at, also those of the decks.
  assert.deepEqual(edge.logs, [], name);
  assert.match(
    await e("document.querySelector('.trackInfo h2')?.textContent"),
    /^(Orchard Wire|Night Drive \d+)$/,
    name,
  );
  assert.ok(
    await e("document.querySelectorAll('.song .rowTitle').length>5"),
    name,
  );
};
const clean = "!!document.querySelector('.song')&&tracksClean()";
const ready = async () => {
  await e(
    "window.tracksClean=()=>[...document.querySelectorAll('.song .rowTitle')].every(n=>!n.textContent.includes(' - '))",
  );
  await until(clean);
};
try {
  await install(fixture);
  // The first time, each name may change once.
  await navigate("library=3000&playing");
  await until("!!document.querySelector('.song')");
  await ready();
  await delay(2500);

  await navigate("library=3000&playing&late");
  await until("window.step==='start'&&!!document.querySelector('.song')");
  await ready();
  await delay(2500);
  await step("the linked source opens", "open=true;bump()");
  await step("read again", "bump()");
  for (let i = 0; i < 4; i++)
    await step(
      "uploads and ratings",
      `for(const s of songs)s.meta={...s.meta,Rating:"${i}"};bump()`,
    );
  await step("a play is counted", "snap.recent=[[songs[0].id,3]];snap.token++");
  await step("a download", "download(1);bump()");
  await step(
    "a new title",
    'songs.at(-1).title="Test artist 1 - 0 Newer";bump()',
  );
  // First by its shown title, among thousands.
  await until("document.body.innerText.includes('0 Newer')");
  assert.equal(
    await e(
      "[...document.querySelectorAll('.song .rowTitle')].some(n=>/0 New 1$/.test(n.textContent))",
    ),
    false,
  );
  await step(
    "a download while checks are paused",
    "snap.library_paused=true;download(2);bump()",
  );
  await until("document.body.innerText.includes('0 New 2')");
  await step("checks go on", "snap.library_paused=false;bump()");
  await step("a linked row is played", "bind()");
  await step("deck loads", "load(0,30);load(1,31)");
  await step(
    "the drive goes",
    'for(const s of songs)s.unavailable="File not found";bump()',
  );
  await step("and returns", "for(const s of songs)delete s.unavailable;bump()");
  await step("a room", "cards()");
  await step("read again in the room", "songs[30].meta={};bump()");
  await step(
    "the drive goes in the room",
    'for(const s of songs)s.unavailable="File not found";bump()',
  );
  const wrong = await e("wrong");
  assert.ok((await e("shown")) > 1000);
  console.log("Original names on the screen", JSON.stringify(wrong));
  await shot("names");
  assert.deepEqual(wrong, {});
  assert.deepEqual(edge.logs, []);
} finally {
  await desk.dispose();
}
