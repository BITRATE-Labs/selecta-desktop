// The lists a DJ is reading stay still for a minute while a library works in
// the background: a Vault sync with failing files, friends' copies, analysis,
// play counts and moving decks. Then only what the DJ does may change them.
// Usage: node Tests/steady-lists-view.mjs [png folder] [dist folder]
import assert from "node:assert/strict";
import console from "node:console";
import process from "node:process";
import { setTimeout as delay } from "node:timers/promises";
import { mock } from "./fake-desk.mjs";
import { openDesk } from "./view-fixture.mjs";

const fixture =
  mock +
  `
{
 const keys=["4A","5A","3A","4B","9A","11B","1A","8B"];
 const styles=["Jungle","Liquid","Neuro","Techno","House","Garage","Halftime"];
 songs.forEach((s,i)=>{
  s.path="C:/Music/"+i+".wav";
  s.artist="Test artist "+i%211;
  s.key=keys[i*7%keys.length];
  s.marks={...s.marks,bpm:166+i*13%17+(i%5)/10};
  s.meta={Genre:styles[i*3%styles.length],TotalTime:String(200+i%180)};
  s.energy=1+i*11%5;
 });
 // Still waiting for analysis.
 window.raw=songs.filter((_,i)=>i>1000&&i%40===0);
 for(const s of raw){s.tagged=false;s.key="";s.marks={...s.marks,bpm:120};delete s.energy;}
 const row=(i)=>songs[i].id;
 catalog.playlists=[
  {key:"mine-1",name:"Friday night",folder:[],ids:Array.from({length:40},(_,i)=>row(20+i*3))},
  {key:"mine-2",name:"Warm up",folder:[],ids:[]},
  {key:"mine-long",name:"Everything",folder:[],ids:songs.slice(0,2000).map(s=>s.id)}];
 catalog.linked.lists=catalog.linked.lists.slice(0,3);
 catalog.linked.outline=[];
 // Rows without a file here, which a friend can play.
 const gone=(i)=>"ab"+String(i).padStart(62,"0");
 for(let i=0;i<30;i++){
  catalog.linked.items[gone(i)]={fields:{Name:"Lent "+i,Artist:"Test artist "+i,AverageBpm:"174",Tonality:keys[i%4],TotalTime:"240",Genre:"Jungle"},issue:"File not found",cues:[],tempos:[],markers:[]};
  catalog.playlists[1].ids.push(gone(i));
 }
 // Files that are only in the Vault, and two uploads that always fail.
 const cloud=Array.from({length:60},(_,i)=>({entry:"cloud"+i,file:"cloudfile"+i,id:"cd"+String(i).padStart(62,"0"),name:"Cloud "+i+".wav",size:99,here:false,
  credit:{title:"Cloud "+i,artist:"Test artist "+i,bpm:170+i%8,durationMs:240000,musicalKey:keys[i%8]}}));
 const me={member:"self",name:"Test DJ",configured:true,vault:true,lab:false,stays:true,scopes:["library:read","vault:read","vault:write","friends:read"]};
 const plan={whole:false,paused:false,uploads:[row(3),row(4)],downloads:[],playlists:[]};
 const friends={all:"matches",enabled:true,version:1,revision:1,index:null,friends:[{memberId:"friend",displayName:"Test friend",mode:"off",override:null,incoming:"matches"}]};
 window.checks=0;
 window.vaultChecks=0;
 window.libraryReads=0;
 const prior=__TAURI_INTERNALS__.invoke;
 __TAURI_INTERNALS__.invoke=async(cmd,args)=>{
  const r=args?.req;
  if(cmd!=="request")return prior(cmd,args);
  if(r.cmd==="library"){libraryReads++;return structuredClone({...await prior(cmd,args),generation:snap.generation});}
  if(r.cmd==="playlist"){
   const list=catalog.playlists.find(l=>l.key===r.key);
   if(r.action==="insert")list.ids.push(...r.ids);
   else (window.edits??=[]).push(r);
   snap.generation++;snap.token++;
   return null;
  }
  if(r.cmd==="selecta"){
   if(["session","account"].includes(r.op))return structuredClone(me);
   if(r.op==="friend_vault_state"){checks++;return structuredClone(friends);}
   if(r.op==="friend_vault_match")return r.args.references.map((_,i)=>"copy"+i);
   return {page:[],isDone:true,friends:[],incoming:[],outgoing:[]};
  }
  if(r.cmd==="selecta_vault"){
   if(r.op==="plan")return structuredClone(plan);
   if(r.op==="list"){vaultChecks++;return structuredClone({complete:true,folders:[{name:"Audio",entries:cloud}]});}
   if(r.op==="keep")return {running:false,transfers:r.ids.map((id,number)=>({id,number,name:"File "+number,up:true,step:"failed",done:0,size:9,note:"Offline"}))};
   return {running:false,transfers:[]};
  }
  return prior(cmd,args);
 };
 // Friends are asked again every three minutes. Here a few times a minute.
 const every=window.setInterval;
 window.setInterval=(f,ms,...rest)=>every(f,ms===180000?14000:ms,...rest);

 window.cause="";
 const tally=window.tally={};
 const note=(what,pane="")=>{const key=what+(pane===""?"":" in pane "+pane);const at=(tally[key]??={});at[cause]=(at[cause]??0)+1;};
 window.Worker=class extends Worker{
  constructor(url,options){
   super(url,options);
   if(options?.name==="Playlist recommendations")note("ranked");
   if(options?.name==="Track order")note("sorted");
  }
 };
 window.pane=(i)=>document.querySelector('[data-pane="'+i+'"]');
 window.tracks=(i)=>[...pane(i).querySelectorAll(".song")].map(r=>r.dataset.track);
 window.place=(i,id)=>pane(i).querySelector('.song[data-track="'+id+'"]')?.getBoundingClientRect().y;
 window.scroller=(i)=>pane(i).querySelector(".songs");
 window.watch=(count)=>{
  for(const key in tally)delete tally[key];
  window.observers=Array.from({length:count},(_,i)=>{
   let order=tracks(i).join(),top=scroller(i).scrollTop;
   const see=new MutationObserver((changes)=>{
    for(const c of changes){
     for(const n of c.addedNodes)if(n.classList?.contains("song"))note("mounted",i);
     for(const n of c.removedNodes)if(n.classList?.contains("song"))note("removed",i);
     const el=c.target.nodeType===1?c.target:c.target.parentElement;
     if(el?.closest(".song"))note("changed",i);
    }
    if(pane(i).querySelector(".emptyLibrary"))note("emptied",i);
    const now=tracks(i).join();
    if(now!==order){order=now;note("reordered",i);}
    if(scroller(i).scrollTop!==top){top=scroller(i).scrollTop;note("scrolled",i);}
   });
   see.observe(scroller(i),{subtree:true,childList:true,characterData:true,attributes:true});
   return see;
  });
 };
 window.unwatch=()=>{observers.forEach(o=>o.disconnect());return tally;};
 // The playheads move all the time.
 every(()=>{for(const d of snap.view.board.decks)if(d.playing)d.pos=(d.pos+1536)%d.length;snap.token++;},32);
 let turn=0;
 const board=window.board=snap.view.board;
 const quiet=[
  ["nothing new",()=>{snap.generation++;}],
  ["Vault copy",()=>{(catalog.selecta_vault??=[]).push(row(900+turn));snap.generation++;dispatchEvent(new Event("vault-library"));}],
  ["analysis",()=>{const s=raw.pop();s.tagged=true;s.key="4A";s.marks={...s.marks,bpm:174};s.energy=3;s.analysis={bpm:174,grid:0,recommended:true,phrases:[]};snap.generation++;}],
  ["play count",()=>{snap.recent=[...snap.recent,[row(950+turn),1]];}],
  ["Master",()=>{board.tempo_master=board.tempo_master?0:1;}],
  ["deck load",()=>{board.decks[3]={...board.decks[3],id:row(960+turn),rev:board.decks[3].rev+1};}],
  ["rating",()=>{songs[970+turn].meta={...songs[970+turn].meta,Rating:"5"};snap.generation++;}],
  ["another playlist",()=>{catalog.playlists[2].ids=[...catalog.playlists[2].ids,row(2500+turn)];snap.generation++;}],
 ];
 window.background=(seconds)=>new Promise(done=>{
  const end=performance.now()+seconds*1000;
  const id=every(()=>{
   if(performance.now()>end){clearInterval(id);cause="after";setTimeout(done,2500);return;}
   const [name,run]=quiet[turn++%quiet.length];
   cause=name;run();snap.token++;
  },1500);
 });
}
`;

const desk = await openDesk(
  "steady-lists",
  process.argv[2],
  () => process.argv[3],
);
const { install, navigate, e, until, shot, size, edge } = desk;
const click = async (pane, selector) => {
  const button = `window.pane?.(${pane})?.querySelector(${JSON.stringify(selector)})`;
  await until(`!!${button} && !${button}.disabled`);
  await e(button + ".click()");
};
const settled = () => delay(1200);

try {
  await install(fixture);
  await size(1600, 1300);
  await navigate("library=6000&playing");
  await until("!!document.querySelector('[data-id=panes-quad]')");
  await e("document.querySelector('[data-id=panes-quad]').click()");
  // Recommended for a playlist, a search in All tracks, and a long playlist
  // by a column. The fourth pane follows Master, which the decks may change.
  await click(0, "[data-source=mine-1]");
  await click(0, "[data-id=recommend-playlist]");
  await click(1, "[data-source=all]");
  await click(1, "[data-id=sort-title]");
  await click(2, "[data-source=mine-long]");
  await click(2, "[data-id=sort-title]");
  await click(3, "[data-source=recommended]");
  await until("[0,1,2,3].every(i=>tracks(i).length>5)&&checks>0");
  await delay(12000);
  await until("tracks(0).length===50");
  await e("[0,1,2].forEach(i=>scroller(i).scrollTop=140)");
  await settled();
  await shot("before");
  // Nothing happens but the timers. A Vault check that ends with failed files
  // must not start the next one by itself.
  await e("cause='timers';window.vaultBefore=vaultChecks;watch(4)");
  await delay(20000);
  assert.deepEqual(await e("unwatch()"), {});
  assert.equal(await e("vaultChecks-vaultBefore"), 0);

  await e("window.reads=libraryReads;watch(4)");
  await e(
    "void (window.finished=false,background(60).then(()=>finished=true))",
  );
  for (let i = 0; !(await e("finished")); i++) {
    assert.ok(i < 90, "the minute ends");
    await delay(1000);
  }
  const seen = await e("unwatch()");
  console.log("Changes in a minute", JSON.stringify(seen));
  assert.ok((await e("libraryReads-reads")) > 20, "the library was read");
  // The analysed track, the longer playlist and a new Master are real changes
  // of the lists that show them. The playlist's matches stay as they were.
  // On a busy computer a change can show after the next one has begun.
  const causes = {
    "changed in pane 1": ["analysis", "play count"],
    sorted: ["another playlist", "nothing new", "after"],
    "changed in pane 2": ["another playlist", "nothing new", "after"],
    "mounted in pane 3": ["Master", "deck load"],
    "removed in pane 3": ["Master", "deck load"],
    "reordered in pane 3": ["Master", "deck load"],
    "changed in pane 3": ["Master", "deck load"],
  };
  for (const [what, by] of Object.entries(seen))
    for (const cause of Object.keys(by))
      assert.ok(causes[what]?.includes(cause), what + " by " + cause);
  await shot("after");

  // Adding the chosen track takes only that row out. The next one is chosen.
  const order = await e("tracks(0)");
  assert.equal(order.length, 50);
  await e(`{
    window.rows=new Map([...pane(0).querySelectorAll(".song")].map(r=>[r.dataset.track,r]));
    window.stayed=()=>tracks(0).every(id=>!rows.has(id)||rows.get(id).isConnected&&rows.get(id)===pane(0).querySelector('[data-track="'+id+'"]'));
    window.chosen=()=>pane(0).querySelector(".song.selected")?.dataset.track;
    window.members=()=>pane(0).querySelector(".openSeed small").innerText;
    cause="DJ";for(const key in tally)delete tally[key];
  }`);
  assert.equal(await e("members()"), "40");
  const added = order[9];
  await e(`rows.get("${added}").click()`);
  await until(`chosen()==="${added}"`);
  const top = await e("scroller(0).scrollTop");
  assert.ok(top > 0);
  await click(0, "[data-id=add-recommendation]");
  await until(`!tracks(0).includes("${added}")&&members()==="41"`);
  const without = (list, ...ids) => list.filter((id) => !ids.includes(id));
  const head = async (n) => (await e("tracks(0)")).slice(0, n);
  assert.deepEqual(await head(49), without(order, added));
  assert.equal(await e("chosen()"), order[10]);
  assert.equal(await e("scroller(0).scrollTop"), top);
  assert.ok(await e("stayed()"), "the other rows were not made again");

  // A row above the view leaves for the playlist and returns, as from another
  // pane. What the DJ is looking at stays under the mouse.
  const watched = order[20];
  const y = await e(`place(0,"${watched}")`);
  const edit = (code) => e(`{${code};snap.generation++;snap.token++}`);
  await edit(`catalog.playlists[0].ids.push("${order[1]}")`);
  await until('members()==="42"');
  assert.deepEqual(await head(48), without(order, added, order[1]));
  assert.ok(Math.abs((await e(`place(0,"${watched}")`)) - y) < 1);
  await edit("catalog.playlists[0].ids.pop()");
  await until('members()==="41"');
  assert.deepEqual(await head(49), without(order, added));
  assert.ok(Math.abs((await e(`place(0,"${watched}")`)) - y) < 1);

  await e(`rows.delete("${order[1]}")`);

  // Less in the playlist, another rating: no new order.
  await edit("window.dropped=catalog.playlists[0].ids.shift()");
  await until('members()==="40"');
  await edit(
    `{const s=songs.find(s=>s.id==="${order[12]}");s.meta={...s.meta,Rating:"5"}}`,
  );
  await settled();
  assert.deepEqual(await head(49), without(order, added));
  assert.ok(await e("stayed()"));
  assert.equal(await e("tally.ranked"), undefined, "nothing was ranked again");

  // A search result beyond the best 50 is not in the list without the search.
  const search = (text) =>
    e(`{const field=pane(0).querySelector(".search input");
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(field,"${text}");
      field.dispatchEvent(new Event("input",{bubbles:true}));}`);
  await search("Night Drive 30");
  await until(`tracks(0).length>5&&!tracks(0).includes("${order[0]}")`);
  const result = await e(`tracks(0).findLast(id=>!rows.has(id))`);
  await e(`pane(0).querySelector('[data-track="${result}"]').click()`);
  await until(`chosen()==="${result}"`);
  await search("");
  await until(`chosen()==="${order[0]}"`);
  assert.equal(await e("scroller(0).scrollTop"), 0);

  // A track that goes to a deck leaves the matches for Master the same way.
  await e("scroller(3).scrollTop=0");
  const deck = await e("tracks(3)");
  await e(
    `board.decks[2]={...board.decks[2],id:"${deck[4]}",rev:9};snap.token++`,
  );
  await until(`!tracks(3).includes("${deck[4]}")`);
  assert.deepEqual((await e("tracks(3)")).slice(0, 49), without(deck, deck[4]));

  // Leaving and returning finds the matches again.
  await click(0, "[data-source=mine-2]");
  await until("!pane(0).querySelector('.playlistMatch')");
  await click(0, "[data-source=mine-1]");
  await click(0, "[data-id=recommend-playlist]");
  await until("tracks(0).length===50&&tally.ranked?.DJ===1");
  assert.ok(!(await e(`tracks(0).includes("${added}")`)));
  assert.notDeepEqual(await head(49), without(order, added));
  assert.deepEqual(edge.logs, []);
  console.log("Lists stay still in the background and change only for the DJ");
} finally {
  await desk.dispose();
}
