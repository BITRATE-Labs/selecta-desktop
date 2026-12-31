// Library changes nobody asked for wait while a deck plays, and are read
// together. What the DJ does shows at once. The Vault check waits for the
// music to stop and works from the library that is already here.
// Run `npm run build` first.
// Usage: node Tests/library-playing-view.mjs [png folder] [dist folder]
import assert from "node:assert/strict";
import console from "node:console";
import process from "node:process";
import { live } from "./live-desk.mjs";
import { openDesk } from "./view-fixture.mjs";

const tracks = 12000;
// The answers are parsed as the real ones are, and as large.
const fixture =
  live +
  `
{
  const prior=__TAURI_INTERNALS__.invoke;
  const me={member:"self",configured:true,vault:true,lab:false,stays:true,scopes:["vault:read","vault:write","library:read","playlists:read","playlists:write"]};
  const plan={whole:true,paused:false,playlists:[],uploads:[],downloads:[]};
  const idle={running:false,background:false,transfers:[]};
  for(const song of songs)song.meta={Comments:"x".repeat(1800)};
  snap.asked=0;
  window.reads=[];window.vault=[];
  window.change=(asked)=>{snap.generation++;if(asked)snap.asked++;snap.token++;};
  const answer=(value)=>JSON.parse(JSON.stringify(value));
  __TAURI_INTERNALS__.invoke=async(cmd,args)=>{
    const r=args?.req;
    if(r?.cmd==="library"){
      const known=r.known===snap.generation;
      reads.push(known?"known":"all");
      if(known)return {generation:r.known,account:{}};
      return answer({...await prior(cmd,args),generation:snap.generation});
    }
    if(r?.cmd==="selecta"&&["account","session"].includes(r.op))return answer(me);
    if(r?.cmd==="selecta"&&r.op==="list")return {rows:[],cursor:null};
    if(r?.cmd!=="selecta_vault")return prior(cmd,args);
    vault.push(r.op);
    if(r.op==="plan")return answer(plan);
    if(r.op==="list")return {complete:true,folders:[{name:"Synthetic",owner:null,entries:songs.map((s,i)=>({entry:"e"+i,id:s.id,file:"f"+i,name:s.title,size:9,here:true}))}]};
    return idle;
  };
  window.blocked=0;
  new PerformanceObserver(list=>{for(const e of list.getEntries())blocked+=e.duration}).observe({type:"longtask"});
}
`;
const { install, navigate, e, until, edge, dispose } = await openDesk(
  "library-playing",
  process.argv[2],
  () => process.argv[3],
);
const wait = (ms) => e(`new Promise(done=>setTimeout(done,${ms}))`);
const full = `reads.filter(r=>r==="all").length`;
try {
  await install(fixture);
  await navigate("library=" + tracks);
  await until(
    `!!document.querySelector("[data-track]")&&vault.includes("list")`,
  );
  await wait(1500);
  await e("desk.controller(0)");
  await until("snap.view.board.decks[0].playing");
  await wait(500);

  await e("reads.length=vault.length=blocked=0");
  for (let n = 0; n < 6; n++) {
    await e("change(false)");
    await wait(700);
  }
  await wait(11000);
  const [reads, checks, blocked] = await e(
    `[${full},vault.length,Math.round(blocked)]`,
  );
  console.log(
    `Six library changes in a playing set: read ${reads} times, Vault asked ${checks} times, window busy for ${blocked} ms.`,
  );
  if (!process.argv[3]) {
    assert.equal(reads, 0);
    assert.equal(checks, 0);
    // The DJ adds one. It is there at once, with the ones that waited.
    await e(
      'songs.find(s=>s.title==="Night Drive 0").title="A Night Drive";change(true)',
    );
    await until(`document.body.innerText.includes("A Night Drive")`);
    assert.equal(await e(full), 1);
    // So does an import, once it is done.
    await e("snap.importing={active:true};change(false)");
    await wait(300);
    assert.equal(await e(full), 1);
    await e("snap.importing={active:false}");
    await until(full + "===2");
    // When the music stops everything catches up.
    await e("change(false)");
    await wait(300);
    assert.equal(await e(full), 2);
    await e("desk.controller(0)");
    await until(full + "===3");
    await e("reads.length=0");
    await wait(8000);
    await until(`vault.includes("list")&&reads.length>=1`);
    await wait(1500);
    assert.deepEqual(
      await e("[...new Set(reads)]"),
      ["known"],
      "the Vault check reads nothing twice",
    );
    assert.deepEqual(edge.logs, []);
    console.log("Asked changes, imports, a stop and the Vault check passed.");
  }
} finally {
  await dispose();
}
