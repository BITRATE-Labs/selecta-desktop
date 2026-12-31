// The bottom bar can observe a sync without opening the account or polling.
// Usage: node Tests/vault-activity-view.mjs [png folder] [dist folder]
import assert from "node:assert/strict";
import console from "node:console";
import process from "node:process";
import { openDesk } from "./view-fixture.mjs";
import { mock } from "./fake-desk.mjs";

const desk = await openDesk(
  "vault-activity",
  process.argv[2],
  () => process.argv[3],
);
const source =
  mock +
  `
  snap.room.online=true;
  const me={member:"self",configured:true,vault:true,lab:false,stays:true,
    scopes:["library:read","playlists:read","playlists:write","vault:read","vault:write"]};
  const prior=__TAURI_INTERNALS__.invoke;
  const plan={whole:!ask.has("playlist")&&!ask.has("off"),paused:ask.has("paused"),uploads:[],downloads:[],
    playlists:ask.has("playlist")?["mine-1"]:[]};
  if(plan.whole)catalog.playlists=[];
  catalog.linked.lists=[];
  const seen=window.seen=[];
  const holds=window.holds=[];
  const edits=window.edits=[];
  const pending=window.pending={running:false,transfers:[],background:true};
  const stored=[];
  let hold=true;
  let yielding=false;
  window.finish=()=>{
    pending.running=false;pending.held=false;
    for(const t of pending.transfers){
      t.step="done";t.done=t.size;
      stored.push({id:t.id,name:t.name,here:true,entry:"entry"+t.number,file:"file"+t.number,size:t.size});
    }
    catalog.selecta_vault=stored.map(t=>t.id);
    catalog.selecta_files=Object.fromEntries(stored.map(t=>[t.id,t.file]));
  };
  __TAURI_INTERNALS__.invoke=async(cmd,args)=>{
    if(cmd!=="request")return prior(cmd,args);
    const r=args.req;
    if(r.cmd==="selecta"){
      if(["account","session"].includes(r.op))return structuredClone(me);
      if(r.op==="list")return {page:ask.has("playlist")
        ? [{id:"test",name:catalog.playlists[0].name,itemCount:1,revision:1}]
        : [],isDone:true};
      if(r.op==="get"){
        await new Promise(done=>window.resumePlaylist=done);
        return null;
      }
    }
    if(r.cmd==="selecta_send")return {conflict:false};
    if(r.cmd!=="selecta_vault")return prior(cmd,args);
    seen.push(r.op);
    if(r.op==="plan"){
      if(ask.has("defer"))await new Promise(done=>window.resumePlan=done);
      if(r.edit){edits.push(r.edit);Object.assign(plan,r.edit)}
      return structuredClone(plan);
    }
    if(r.op==="hold_sync"){
      if(r.member!==me.member)throw Error("Wrong member");
      holds.push(r.paused);
      if(r.paused && pending.running){
        yielding=true;
        pending.running=false;pending.held=true;
        pending.transfers[0].step="waiting";
      }
      return null;
    }
    if(r.op==="continue_sync"){
      if(holds.at(-1)!==false||!pending.held)throw Error("Unexpected resume");
      pending.held=false;pending.running=true;
      pending.transfers[0].step="working";
      return structuredClone(pending);
    }
    if(r.op==="progress")return {running:pending.running,bytes:0,total:0,count:pending.transfers.length,
      up:true,complete:1,failed:0,currentSize:100,currentBytes:pending.transfers[0]?.done};
    // The account can observe a running chunk before the worker yields.
    if(r.op==="status" && yielding){
      yielding=false;
      return {...structuredClone(pending),running:true,held:false};
    }
    if(r.op==="list"){
      if(ask.has("fail"))throw Error("List unavailable");
      if(hold){hold=false;await new Promise(done=>window.resume=done)}
      return {complete:true,folders:[{name:"Audio",entries:structuredClone(stored)}]};
    }
    if(r.op==="keep"){
      if(!r.sync||holds.at(-1))throw Error("Unexpected upload");
      pending.running=true;
      pending.transfers=r.ids.map((id,i)=>({id,number:i,name:"File "+i,up:true,
        step:i===0?"working":i===1?"done":"waiting",done:i===0?35:i===1?100:0,size:100,note:""}));
      if(ask.has("slow"))await new Promise(done=>window.releaseBatch=done);
    }
    if(r.op==="keep"||r.op==="status")return structuredClone(pending);
    throw Error("Unexpected Vault operation");
  };
  window.badge=()=>document.querySelector('[data-id="vault-activity"]');
  window.workButton=()=>document.querySelector('[data-id="background-work"]');
  window.work=id=>document.querySelector('.workPanel:popover-open [data-id="work-'+id+'"]');
  window.tip=()=>document.querySelector(".deckHint")?.textContent;
  window.where=el=>{const r=el.getBoundingClientRect();return [r.x,r.y,r.width,r.height]};
  window.pins=()=>[...document.querySelectorAll("footer > *,.stemSlot > button")].map(where);
`;
try {
  const { e, install, navigate, call, until, shot, edge, key } = desk;
  await install(source);
  const open = async (mode) => {
    await navigate("library=2&" + mode);
    await until(
      `location.search.endsWith("&${mode}") && window.seen?.includes("plan") && !!window.badge?.()`,
    );
    if (mode !== "idle") await e('dispatchEvent(new Event("online"))');
  };
  const hover = async () => {
    await call("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x: 1,
      y: 1,
    });
    const [x, y, w, h] = await e("where(badge())");
    assert.deepEqual([w, h], [22, 22]);
    assert.ok(
      await e(`document.elementFromPoint(${x + 11},${y + 11})===badge()`),
    );
    await call("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x: x + 11,
      y: y + 11,
    });
  };
  const panel = async () => {
    await e("workButton().click()");
    await until('!!work("open-vault")');
  };
  const close = async () => {
    await key("Escape", "Escape");
    await until(
      '!work("open-vault") && !document.querySelector("dialog[open],.cloudLibrary")',
    );
  };
  const toggle = async (paused, control = "vault") => {
    await until(`!!work("${control}") && !work("${control}").disabled`);
    await e(`work("${control}").click()`);
    await until(
      `!!badge()?.dataset.paused===${paused} && holds.at(-1)===${paused}`,
    );
  };

  // A reconnect while the saved pause is being read must not start a listing.
  await open("paused&defer");
  await e("new Promise(done=>setTimeout(done,50))");
  assert.deepEqual(await e("seen"), ["plan"]);
  await e("resumePlan()");
  await until("!!badge().dataset.paused");

  for (const mode of ["off", "paused"]) {
    await open(mode);
    assert.equal(await e("!!badge().dataset.paused"), mode === "paused");
    if (mode === "off") {
      // A signed-in desk loads its playable Vault inventory once even with
      // no uploads or playlist sync selected. A second reconnect uses it.
      await until("!!window.resume");
      await e("resume()");
      await e('dispatchEvent(new Event("online"))');
      await e("new Promise(done=>setTimeout(done,50))");
      assert.deepEqual(await e("seen"), ["plan", "list"]);
    } else assert.deepEqual(await e("seen"), ["plan"]);
    await e('document.querySelector("[data-id=background-work]").click()');
    await until('!!work("open-vault")');
    if (mode === "paused") {
      assert.equal(await e('work("vault").innerText'), "Resume");
      await e('work("vault").click()');
      await until('work("vault").innerText==="Pause"');
      assert.deepEqual(await e("edits"), [{ paused: false }]);
      assert.deepEqual(await e("holds"), []);
    } else assert.ok(await e('!work("vault")'));
    await close();
  }

  await open("idle");
  await e('document.querySelector("[data-id=background-work]").click()');
  await until('!!work("vault")');
  assert.equal(await e("!!badge().dataset.running"), false);
  await toggle(true, "all");
  await e('dispatchEvent(new Event("online"))');
  await e("new Promise(done=>setTimeout(done,1650))");
  assert.deepEqual(await e("seen"), ["plan", "hold_sync"]);
  await toggle(false, "all");
  await until(
    '!!window.resume && badge()?.ariaDescription.includes("Checking whole library")',
  );
  assert.deepEqual(await e("edits"), []);
  await close();

  await open("whole");
  await until(
    '!!window.resume && badge()?.ariaDescription.includes("Checking whole library")',
  );
  assert.ok(await e("!seen.includes('keep') && !seen.includes('progress')"));
  await hover();
  await until('tip()?.includes("Checking whole library")');
  await shot("vault-checking");
  const before = await e("pins()");
  assert.ok(await e("badge().getAnimations({subtree:true}).length>0"));
  await call("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-reduced-motion", value: "reduce" }],
  });
  await until("!badge().getAnimations({subtree:true}).length");
  await call("Emulation.setEmulatedMedia", { features: [] });
  await e(
    'snap.stems={available:true,decks:n8(()=>null),activity:{cpu:8}};snap.token++;dispatchEvent(new Event("desk-changed"))',
  );
  await until("!!workButton()?.dataset.stems");
  assert.deepEqual(await e("pins()"), before);
  assert.ok(
    await e(
      'document.querySelectorAll(".stemSlot > button").length === 2 && workButton().ariaDescription.includes("8% of total CPU") && badge().ariaDescription.includes("Checking whole library")',
    ),
  );
  assert.ok(
    await e(
      'getComputedStyle(badge().querySelector("path")).stroke.startsWith("rgb") && !badge().querySelector("linearGradient,radialGradient")',
    ),
  );
  await shot("vault-and-stems");
  await panel();
  await toggle(true);
  await until('badge().ariaDescription.includes("Sync paused")');
  // Stems still own the orbit until their worker goes idle.
  assert.ok(
    await e(
      'workButton().getAnimations({subtree:true}).some(a=>a.playState==="running")',
    ),
  );
  await e(
    'snap.stems.activity=null;snap.token++;dispatchEvent(new Event("desk-changed"))',
  );
  await until('badge().ariaDescription==="Sync paused"');
  assert.ok(
    await e(
      'badge().getAnimations({subtree:true}).every(a=>a.playState==="paused")',
    ),
  );
  await e("resume()");
  await e("new Promise(done=>setTimeout(done,100))");
  assert.ok(await e('!seen.includes("keep") && !edits.length'));
  await shot("vault-check-paused");
  await toggle(false);
  await close();
  await until('badge()?.ariaDescription.includes("Uploading to Vault")');
  await hover();
  await until('tip()?.includes("35% of current file")');
  assert.ok(await e('tip().includes("1 of 7 files complete")'));
  await e("pending.transfers[0].done=63");
  await until('tip()?.includes("63% of current file")');
  await shot("vault-upload");
  await panel();
  await toggle(true);
  const count = await e('seen.filter(op=>op==="status").length');
  await e("new Promise(done=>setTimeout(done,650))");
  assert.equal(await e('seen.filter(op=>op==="status").length'), count);
  assert.ok(await e('pending.held && pending.transfers[1].step==="done"'));
  const listings = await e('seen.filter(op=>op==="list").length');
  await e('work("open-vault").click()');
  await until(
    'document.querySelector("[data-id=vault-transfers]")?.innerText.includes("Sync paused")',
  );
  assert.ok(
    await e(
      '!document.querySelector("[data-id=vault-transfers]").innerText.includes("Stopped")',
    ),
  );
  await until(
    'document.querySelector("[data-id=vault-pause-sync]")?.innerText==="Resume"',
  );
  assert.equal(await e('seen.filter(op=>op==="list").length'), listings + 1);
  await e('document.querySelector("[data-id=vault-pause-sync]").click()');
  await until('seen.includes("continue_sync") && pending.running');
  await close();
  assert.deepEqual(await e("holds"), [true, false, true, false]);
  assert.deepEqual(await e("edits"), []);
  assert.equal(await e('seen.filter(op=>op==="keep").length'), 1);
  await e("finish()");
  await until('badge().ariaDescription==="Cloud storage" && !tip()');
  assert.deepEqual(await e("pins()"), before);
  assert.ok(await e("!seen.includes('progress')"));

  await open("playlist");
  await until(
    '!!window.resume && badge()?.ariaDescription.includes("Checking playlist")',
  );
  await e("resume()");
  await until(
    '!!window.resumePlaylist && badge()?.ariaDescription.includes("Checking playlist 1 of 1")',
  );
  assert.ok(await e('badge().ariaDescription.includes("Friday night")'));
  await panel();
  await toggle(true);
  await e("resumePlaylist()");
  await close();
  await e('document.querySelector(".current [data-source=vault]").click()');
  await until(
    'document.querySelector(".vaultBar")?.innerText.includes("Sync paused")',
  );
  assert.ok(
    await e(
      '!seen.includes("keep") && !seen.includes("progress") && !edits.length',
    ),
  );
  await e(
    '[...document.querySelectorAll(".vaultBar button")].find(b=>b.innerText==="Resume").click()',
  );
  await until('seen.includes("progress") && holds.at(-1)===false');
  assert.deepEqual(await e("edits"), []);
  await until('badge()?.ariaDescription.includes("Uploading to Vault")');
  await e("finish()");
  await until('badge().ariaDescription==="Cloud storage"');

  // The native keep call normally blocks until the entire batch completes.
  await open("slow");
  await until("!!window.resume");
  // The earlier exercise left a Vault pane visible. Return to the library
  // so closing Background work leaves no transfer view on screen.
  await e('document.querySelector(".current [data-source=all]").click()');
  await until('!document.querySelector(".vaultBar")');
  await e("resume()");
  await until("!!window.releaseBatch");
  assert.ok(await e("!seen.includes('progress')"));
  await panel();
  await until(
    'work("vault")?.parentElement.innerText.includes("1 of 7 files complete")',
  );
  await e("pending.transfers[0].done=63");
  await until(
    'work("vault")?.parentElement.innerText.includes("63% of current file")',
  );
  await shot("vault-live-counts");
  await e('work("open-vault").click()');
  await until(
    'document.querySelector("[data-id=vault-transfers]")?.innerText.includes("1 of 7 files complete · 63% of current file")',
  );
  // The progress can be closed, and stays closed until the transfer ends.
  const moves = '!!document.querySelector("[data-id=vault-transfers]")';
  await shot("vault-progress");
  await e('document.querySelector("[data-id=sync-hide]").click()');
  await until("!" + moves);
  await e("pending.transfers[0].done=80");
  await e("new Promise(done=>setTimeout(done,900))");
  assert.equal(await e(moves), false);
  await close();
  const polls = await e('seen.filter(op=>op==="progress").length');
  await e("new Promise(done=>setTimeout(done,650))");
  assert.equal(await e('seen.filter(op=>op==="progress").length'), polls);
  await e("finish();releaseBatch()");
  await until('badge().ariaDescription==="Cloud storage"');

  await open("fail");
  await until("badge()?.dataset.problem==='true'");
  assert.equal(await e("badge().getAnimations({subtree:true}).length"), 0);
  assert.ok(await e('!badge().querySelector(".stemRibbon,.vaultRibbon")'));
  await e("badge().click()");
  await until(
    'document.querySelector(".vaultPolicy")?.innerText.includes("List unavailable")',
  );
  assert.deepEqual(edge.logs, []);
  console.log(
    "Vault checking, transfers, session pause, layout, reduced motion and failure checks passed.",
  );
} finally {
  await desk.dispose();
}
