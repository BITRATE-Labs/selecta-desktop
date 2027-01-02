// Loading a Beatport track that is not on disk, with a fake account and
// generated titles. Run `npm run build` first.
// Usage: node Tests/beatport-load-view.mjs [png folder]
import assert from "node:assert/strict";
import console from "node:console";
import { setTimeout as delay } from "node:timers/promises";
import { mock } from "./fake-desk.mjs";
import { openDesk } from "./view-fixture.mjs";

const { install, navigate, e, until, shot, key, size, dispose } =
  await openDesk("beatport-load");
const scene = `
snap.room.online=true;
const track=(i)=>({id:String(7000000+i),title:"Amber Relay "+i,artist:"Artist "+i,label:"",isrc:"",key:"4A",bpm:174,seconds:300});
const items=[0,1,2,3].map(track);
window.files=[];window.queue=[];window.unsaved=[];window.denied="";window.bytes=0;window.asked=[];window.loads=[];
const before=window.__TAURI_INTERNALS__.invoke;
window.__TAURI_INTERNALS__.invoke=async(cmd,a)=>{
 const q=a?.req;
 if(cmd!=="request")return before(cmd,a);
 if(q.cmd==="features")return {kind:"release",on:{beatport_signin:true},list:[]};
 if(q.cmd==="library")return {songs:files,demos:[],root:"",qa:"",generation:snap.generation,catalog:{local:{},jumps:[],playlists:[],beatport:{pinned:{},files:Object.fromEntries(files.map(f=>[f.id,f.bp])),sets:{"bp-playlist-1":{key:"bp-playlist-1",name:"Set",items,listed:4}}}}};
 if(q.cmd==="control"){loads.push(q.change);return null;}
 if(q.cmd!=="beatport")return before(cmd,a);
 if(q.op==="status")return {account:{signed:!ask.has("out"),signing:false,configured:true,lab:false,canRemember:true},sync:{running:false,done:1,total:1,problems:[],skipped:0,requests:0,waiting:null,stopped:null,synced:1.7e9},scan:null,folder:"",purchases:null,
  waiting:queue.slice(1),task:{unsaved,active:queue.length>0,checking:false,cancelling:false,bytes,current:queue[0]??"",title:"",total:1,complete:0,skipped:0,errors:denied?[{id:denied,message:"Beatport didn\\u2019t allow this action for your account. Check your plan and the track\\u2019s availability."}]:[]}};
 if(q.op==="download"){asked.push(q);queue.unshift(...q.tracks.filter(t=>!unsaved.includes(t)));return {added:1,paused:false};}
 if(q.op==="music_status")return {roots:[],prefer:true,matches:0,compared:0,progress:{phase:"ready",total:0,done:0,checked:0,reused:0,unreadable:0,offline:[],error:"",run:1}};
 return null;
};
// The download ends and the library has the file.
window.land=(id)=>{const t=items.find(t=>t.id===id);queue=queue.filter(q=>q!==id);unsaved=unsaved.filter(q=>q!==id);
 files=[...files,{id:id.padStart(64,"0"),bp:id,title:t.title,artist:t.artist,key:"4A",tagged:true,marks:{bpm:174,grid:0,cue:48000,drop:0},path:"C:/Music/"+id+"_x.flac",meta:{TotalTime:"300",BeatportTag:id}}];snap.generation++;};
window.row=(i)=>[...document.querySelectorAll(".song[data-track]")].find(r=>r.innerText.includes("Amber Relay "+i));
window.open2=(i)=>row(i).dispatchEvent(new MouseEvent("dblclick",{bubbles:true,detail:2}));
window.fetching=(i)=>document.querySelector('[data-id="deck-fetch-'+i+'"]')?.innerText;
window.dialog=()=>document.querySelector("dialog[open]");
`;
const open = async (extra = "") => {
  await navigate("empty&" + extra);
  await until("!!window.row && !!row(3)");
};
try {
  await install(mock + scene);
  await open();
  // Two in a row take two decks. Each says what it waits for.
  await e("bytes=12.5*1048576;open2(0)");
  await until(`fetching(0)==="Downloading 12.5 MB \u00b7 Amber Relay 0"`);
  await e("open2(1)");
  await until(
    `!!fetching(1)?.includes("Amber Relay 1")&&fetching(0).startsWith("Queued")`,
  );
  assert.deepEqual(
    await e("asked.map(({tracks,quality,deck})=>[tracks,quality,deck])"),
    [
      [["7000000"], "lossless", true],
      [["7000001"], "lossless", true],
    ],
  );
  assert.equal(await e("!!dialog()"), false);
  for (const width of [1440, 1024, 820]) {
    await size(width, 820);
    await delay(150);
    await shot("deck-" + width);
  }
  await size(1440, 900);
  await e(`land("7000001")`);
  await until("loads.length===1");
  await e(`land("7000000")`);
  await until("loads.length===2");
  assert.deepEqual(
    await e("loads.map(({side,op,id})=>[side,op,id.replace(/^0+/,'')])"),
    [
      [1, "select", "7000001"],
      [0, "select", "7000000"],
    ],
  );
  await delay(300);
  assert.equal(await e("loads.length"), 2, "a late track never starts itself");
  assert.equal(await e("fetching(0)??fetching(1)??''"), "");

  // The file arrived with a playlist, but the library does not have it yet.
  await open();
  await e(`unsaved=["7000000"];queue=["7000002"];open2(0)`);
  await until(`fetching(0)==="Checking audio \u00b7 Amber Relay 0"`);
  await delay(3000);
  assert.ok(await e("fetching(0)"), "the deck still waits for it");
  await e(`land("7000000")`);
  await until("loads.length===1");

  // Three loaded decks, and one that still checks a file.
  await open();
  await e(`snap.view.board.decks.forEach((d,i)=>{if(i<3)Object.assign(d,{id:String(i+1).repeat(64),length:48000*300});});
    snap.checking=[false,false,false,true];snap.deck_settings.smart_load=false;snap.token++`);
  await delay(200);
  await e("open2(0)");
  await until(
    `document.body.innerText.includes("No free deck. Choose a deck.")`,
  );
  assert.equal(await e("asked.length"), 0);
  await shot("no-free-deck");

  // The chosen deck played something else meanwhile. It stays.
  await open();
  await e("row(2).click()");
  await key("2");
  await until("!!fetching(1)");
  await e(
    `Object.assign(snap.view.board.decks[1],{id:"9".repeat(64),length:48000*300,rev:9,playing:true});snap.token++`,
  );
  await delay(200);
  await e(`land("7000002")`);
  await until("!fetching(1)");
  await delay(200);
  assert.deepEqual(await e("loads"), []);

  // Beatport's own reason, at the track.
  await open();
  await e("open2(3)");
  await until("!!fetching(0)");
  await e(`denied="7000003";queue=[]`);
  await until("!!dialog()");
  await until(
    `document.querySelector(".bpMessage").innerText.includes("for your account")`,
  );
  assert.equal(
    await e(`document.querySelector(".bpDetail h3").innerText`),
    "Amber Relay 3",
  );
  assert.equal(await e("fetching(0)??''"), "");
  await shot("refused");

  await open("out");
  await e("open2(3)");
  await until(`!!document.querySelector('[data-id="bp-sign-here"]')`);
  assert.equal(await e("asked.length"), 0);
  await shot("signed-out");
  console.log("Beatport loads to the chosen deck passed.");
} finally {
  await dispose();
}
