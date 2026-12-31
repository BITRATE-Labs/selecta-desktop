// Real library and controller surfaces, with a read-only in-memory account.
import assert from "node:assert/strict";
import console from "node:console";
import { setTimeout as delay } from "node:timers/promises";
import { openDesk } from "./view-fixture.mjs";
import { mock } from "./fake-desk.mjs";

const desk = await openDesk("cloud-library");
const { install, navigate, until, e, shot, key, size, edge } = desk;
const source =
  mock +
  `
{
 const prior=__TAURI_INTERNALS__.invoke;
 const me={member:"self",name:"Test DJ",configured:true,lab:false,vault:true,stays:true};
 const summary=(id,name,itemCount=1)=>({id,name,itemCount,revision:1});
 const shared=summary("shared","Shared picks");
 const here=summary("here",catalog.playlists[0].name,40);
 const plan={whole:false,paused:false,uploads:[],downloads:[],playlists:[]};
 const page=(...values)=>({page:values,isDone:true});
 const list=window.cloudReads=[];
 const unexpected=window.unexpected=[];
 const dismissed=window.dismissed=[];
 window.received=()=>[...document.querySelectorAll(".song")].map(r=>r.innerText.match(/Received \\d/)?.[0]).filter(Boolean);
 window.trackMenu=name=>[...document.querySelectorAll(".song")].find(r=>r.innerText.includes(name))
  .dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,cancelable:true,button:2,clientX:300,clientY:600}));
 const group=(groupId,name)=>({groupId,name,closed:false});
 catalog.selecta_links={"mine-1":{source:"here",revision:1,rows:[]}};
 window.el=id=>document.querySelector('[data-id="'+id+'"]');
 window.q=s=>document.querySelector(s);
 window.input=(el,val)=>{
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(el,val);
  el.dispatchEvent(new Event("input",{bubbles:true}));
 };
 window.libraryState=()=>[q(".search input").value,q(".songs").scrollTop,q('.song[tabindex="0"]')?.dataset.track];
 __TAURI_INTERNALS__.invoke=async(cmd,args)=>{
  const r=args?.req;
  if(cmd!=="request"||!r?.cmd?.startsWith("selecta")||r.cmd==="selecta_analytics")return prior(cmd,args);
  list.push(r.op);
  if(r.cmd==="selecta"){
    if(["session","account"].includes(r.op))return me;
    if(r.op==="groups")return page(group("g1","Club nights"),group("g2","New releases"));
    if(r.op==="group")return r.groupId==="g1" ? page(shared,here) : page(summary("new","New picks"));
    if(r.op==="list"&&window.manyLists){
      const n=Number(r.cursor??0);
      if(n===window.heldPage)await new Promise(done=>window.releasePage=done);
      if(n===window.brokenPage)throw Error("Offline");
      return {page:[summary("p"+n,"Night "+n)],isDone:n===6,continueCursor:String(n+1)};
    }
    if(r.op==="list")return r.kind==="shared" ? page(shared) : page(here,summary("practice","Practice list",16));
    if(r.op==="friend_track_dismiss"){dismissed.push(r.args.shareId);return {removed:true};}
    if(r.op==="friends")return {me:{memberId:"self",displayName:"Test DJ"},friends:[],incoming:[],outgoing:[]};
    if(r.op==="get"&&r.crateId==="shared"){
      const ref={kind:"file",fileId:"f1"};
      return {...shared,groupId:"g1",targets:[{ref,title:"Example track", artist:"Test artist"}],
        items:[{ref,position:0,entryId:"e1",groupEntryId:"a1",fileSha:songs[0].id,sizeBytes:128,available:true}]};
    }
  }
  if(r.cmd==="selecta_vault"){
    if(r.op==="plan"&&!r.edit)return plan;
    if(r.op==="list")return {complete:true,folders:[{name:"Shared tracks",owner:"Friend",entries:[1,2,3].map(n=>(
      {entry:"v"+n,name:"Received "+n+".wav",size:128,id:String(n).repeat(64),file:"vf"+n,here:false,...(n<3&&{share:"grant"+n})}))}]};
    if(r.op==="status")return {transfers:window.transfers??[],running:false};
  }
  unexpected.push(r.cmd+" "+r.op);
  throw Error("Unexpected cloud request");
 };
}
`;
const click = async (id) => {
  await until(`!!window.el?.("${id}") && !el("${id}").disabled`);
  await e(`el("${id}").click()`);
};
try {
  await install(source);
  await navigate("library=300&playing");
  await until(
    '!!window.el?.("vault-activity") && !!el("cloud-playlists") && !!q(".song")',
  );
  await e('input(q(".search input"),"Night Drive")');
  await until('q(".song").getAttribute("aria-setsize")==="300"');
  await e('q(".songs").scrollTop=1100');
  await until("!!q('.song[data-position=\"55\"]')");
  await e("q('.song[data-position=\"55\"]').click()");
  await delay(100);
  const before = await e("libraryState()");
  assert.ok(before[1] > 0 && before[2]);
  const tabs = () =>
    e('["toggleLibrary","toggleCloud"].map(id=>el(id)?.ariaPressed)');
  assert.deepEqual(await tabs(), ["true", "false"]);
  await e(
    'window.dialogsWhileSwitching=[];new MutationObserver(changes=>{for(const c of changes)for(const n of c.addedNodes)if(n.matches?.("dialog"))dialogsWhileSwitching.push(n.outerHTML.slice(0,80))}).observe(document.body,{childList:true,subtree:true})',
  );
  await click("toggleCloud");
  await until('!!q(".cloudLibrary") && !!el("cloud-show-0")');
  assert.deepEqual(await tabs(), ["false", "true"]);
  await click("toggleLibrary");
  await until('!q(".cloudLibrary") && !q(".paneGrid").inert');
  assert.deepEqual(await e("libraryState()"), before);
  assert.deepEqual(await tabs(), ["true", "false"]);
  await click("cloud-playlists");
  await until('!!el("cloud-show-0")');
  assert.ok(
    await e(
      'q(".crate > .cloudLibrary") && q(".paneGrid").inert && getComputedStyle(q(".paneGrid")).opacity === "0" && !q("dialog[open]")',
    ),
  );
  await click("selecta-groups");
  await until(
    'el("selecta-group-0")?.ariaPressed==="true" && !!el("selecta-open-0")',
  );
  assert.ok(await e('!cloudReads.includes("get") && !!el("cloud-show-1")'));
  await shot("groups");
  await click("selecta-group-1");
  await until('el("selecta-open-0")?.innerText.includes("New picks")');
  await click("selecta-group-0");
  await click("selecta-open-0");
  await until('el("selecta-count")?.textContent==="1 ready"');
  await shot("group-review");
  await click("selecta-group-back");
  await until('!!el("selecta-group-0") && !!el("selecta-open-0")');
  await click("vault-activity");
  await until(
    'el("selecta-vault")?.ariaPressed==="true" && !!el("vault-list")',
  );
  assert.equal(await e('document.querySelectorAll(".cloudLibrary").length'), 1);
  await shot("vault");
  await key("Escape", "Escape");
  await until('!q(".cloudLibrary") && !q(".paneGrid").inert');
  assert.deepEqual(await e("libraryState()"), before);
  await click("vault-activity");
  await until('!!el("vault-list")');
  await click("selecta-shared");
  await until('el("selecta-open-0")?.innerText.includes("Shared picks")');
  await click("selecta-groups");
  await until('!!el("cloud-show-1")');
  // A search reads the pages that are not loaded yet by itself.
  await e("window.manyLists=true");
  await click("selecta-shared");
  await until('!!el("selecta-more") && !el("selecta-more").disabled');
  await e('input(el("selecta-search"),"night 6")');
  await until('el("selecta-open-0")?.innerText.includes("Night 6")');
  await until('!q(".selLists [role=status]") && !el("selecta-more")');
  await e('input(el("selecta-search"),"nothing")');
  await until('q(".selPages").innerText.includes("No matches")');
  // A page that can't be read leaves the rest to Load more.
  await e("window.brokenPage=2");
  await click("selecta-shared");
  await until('!!el("selecta-more") && !el("selecta-more").disabled');
  await e('input(el("selecta-search"),"night 6")');
  await until('!!el("selecta-error") && !!el("selecta-more")');
  assert.equal(
    await e('q(".selPages").innerText.includes("No matches")'),
    false,
  );
  await shot("search-stopped");
  await e("window.brokenPage=undefined");
  await click("selecta-more");
  await until('el("selecta-open-0")?.innerText.includes("Night 6")');
  // A match opens while the search still reads, and other tabs stay open.
  await e("window.heldPage=2");
  await click("selecta-owned");
  await until('!!el("selecta-more") && !el("selecta-more").disabled');
  await e('input(el("selecta-search"),"night")');
  await until("!!window.releasePage");
  assert.equal(await e('el("selecta-open-1").disabled'), false);
  await click("selecta-shared");
  await until(
    'el("selecta-shared").ariaPressed==="true" && !!el("selecta-more")',
  );
  await e("window.heldPage=undefined;releasePage()");
  await delay(100);
  assert.equal(await e('!!el("selecta-open-1")'), false);
  // Closed progress comes back for a queue that ended out of sight.
  const ended = (number) =>
    e(
      `window.transfers=[{number:${number},name:"Tone.wav",size:1,done:0,step:"failed",note:"Refused",up:true}]`,
    );
  await ended(1);
  await click("sync-hide");
  await until('!el("vault-transfers")');
  await delay(900);
  assert.equal(await e('!!el("vault-transfers")'), false);
  await ended(2);
  await until('!!el("vault-retry")');
  await e("window.transfers=[]");
  await until('!el("vault-transfers")');
  await e("window.manyLists=false");
  await click("selecta-groups");
  await until('!!el("cloud-show-1")');
  for (const [w, h] of [
    [1024, 768],
    [760, 640],
    [1440, 900],
  ]) {
    await size(w, h);
    await delay(150);
    assert.ok(
      await e('q(".selecta").clientWidth>=q(".selecta").scrollWidth-1'),
    );
    assert.ok(await e('el("selecta-library").getBoundingClientRect().width>0'));
    await shot("cloud-" + w);
  }
  await click("cloud-show-1");
  await until('!q(".cloudLibrary") && !!q(\'.songs[data-playlist="mine-1"]\')');
  await click("vault-activity");
  await click("vault-browse-tracks");
  await until('!q(".cloudLibrary") && !!q(".vaultBar")');
  assert.deepEqual(await e("dialogsWhileSwitching"), []);
  // A received track leaves the list after a second press, or one with Shift.
  await until("received().length===3");
  await e('trackMenu("Received 1")');
  await click("dismiss-share");
  await until('el("dismiss-share")?.innerText.includes("again")');
  await shot("dismiss-share");
  assert.deepEqual(await e("dismissed"), []);
  await click("dismiss-share");
  await until("received().length===2");
  await e('trackMenu("Received 2")');
  await until('!!el("dismiss-share")');
  await e(
    'el("dismiss-share").dispatchEvent(new MouseEvent("click",{bubbles:true,shiftKey:true}))',
  );
  await until("received().length===1");
  assert.deepEqual(await e("dismissed"), ["grant1", "grant2"]);
  await e('trackMenu("Received 3")');
  await until('!!el("vault-download-selected")');
  assert.equal(await e('!!el("dismiss-share")'), false);
  await key("Escape", "Escape");
  await e("void dialogsWhileSwitching.splice(0)");
  await click("toggleLibrary");
  await until('!q(".crate")');
  assert.deepEqual(await tabs(), ["false", "false"]);
  await click("toggleCloud");
  await until('!!q(".crate > .cloudLibrary")');
  assert.deepEqual(await tabs(), ["false", "true"]);
  await click("toggleCloud");
  await until('!q(".crate")');
  assert.deepEqual(await tabs(), ["false", "false"]);
  await click("vault-activity");
  await until('!!q(".crate > .cloudLibrary")');
  await click("toggleLibrary");
  await until('!!q(".paneGrid") && !q(".cloudLibrary")');
  assert.deepEqual(await e("dialogsWhileSwitching"), []);
  assert.ok(await e("snap.view.board.decks[0].playing"));
  assert.deepEqual(await e("unexpected"), []);
  assert.deepEqual(edge.logs, []);
  console.log(
    "Cloud library, group switching, linked playlists, direct Vault and return state passed.",
  );
} finally {
  await desk.dispose();
}
