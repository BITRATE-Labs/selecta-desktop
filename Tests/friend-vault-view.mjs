// A friend's Vault in the built desk: the access choices, a row that a friend's
// copy fills, one whose load fails and one that nobody could answer for.
import assert from "node:assert/strict";
import console from "node:console";
import { openDesk } from "./view-fixture.mjs";
import { mock } from "./fake-desk.mjs";

const desk = await openDesk("friend-vault");
const { install, navigate, e, until, size, shot, dispose, edge } = desk;
const ref = (n) => "ref:spotify:" + String(n).repeat(22);
const scene =
  mock +
  `
{
  const bridge=window.__TAURI_INTERNALS__, original=bridge.invoke;
  const member="test-owner";
  const scopes=["friends:read","friends:write","vault:read","vault:write"];
  window.offline=ask.has("offline"); window.broken=true; window.writes=[]; window.plays=0;
  const friend=(memberId,displayName,incoming)=>({memberId,displayName,mode:"off",override:null,incoming});
  const access={all:"matches",enabled:true,revision:1,version:1,formats:["wav","aiff"],
    friends:[friend("a","Studio account","matches"),friend("b","Second account","browse"),friend("c","Third account","off")]};
  const refs=["Filled","Fails","Nobody has it"];
  catalog.playlist_references=Object.fromEntries(refs.map((title,i)=>
    ["ref:spotify:"+String(i+1).repeat(22),{title,artist:"Fixture",seconds:"200"}]));
  catalog.playlists.push({key:"mine-00000000000000ff",name:"Friend rows",folder:[],ids:Object.keys(catalog.playlist_references)});
  if(snap.room)snap.room.online=true;
  for(const board of [snap.view.board,snap.plan])if(board)Object.assign(board.decks[1],{id:blank,length:0,playing:false,pos:0,starts:0,owner:"solo"});
  bridge.invoke=async(cmd,a)=>{
    const r=a?.req;
    if(cmd!=="request"||!["selecta","selecta_vault"].includes(r.cmd))return original(cmd,a);
    if(r.cmd==="selecta_vault")return r.op==="plan"
      ?{whole:false,paused:true,uploads:[],downloads:[],playlists:[]}:{complete:true,folders:[],running:false,transfers:[]};
    if(["session","account"].includes(r.op))return {configured:true,member,vault:true,stays:true,pending:null,scopes,more:[]};
    if(r.op==="friends")return {me:{memberId:member,displayName:"Test owner"},link:"local",incoming:[],outgoing:[],
      friends:access.friends.map(({memberId,displayName})=>({memberId,displayName}))};
    if(r.op.startsWith("friend_vault")&&window.offline)throw Error("No connection");
    if(r.op==="friend_vault_state")return structuredClone(access);
    if(r.op==="friend_vault_set"){
      writes.push(r.args.change);access.revision++;
      const {memberId,mode,all}=r.args.change;
      if(all)access.all=all;
      for(const f of access.friends){if(f.memberId===memberId)f.override=mode;f.mode=f.override??access.all;}
      return structuredClone(access);
    }
    if(r.op==="friend_vault_match")return r.args.references.map(({title})=>
      r.args.ownerId==="a"&&title!=="Nobody has it"?"copy-"+title:null);
    if(r.op==="friend_vault_play"){plays++;if(broken)throw Error("No connection");return {};}
    if(r.op.startsWith("friend_"))return {};
    if(["list","groups"].includes(r.op))return {page:[],isDone:true};
    return original(cmd,a);
  };
}
`;
const row = (n) => `document.querySelector('[data-track="${ref(n)}"]')`;
const label = (n) => row(n) + "?.getAttribute('aria-label')";
const openList = async () => {
  const list = `document.querySelector('[data-pane="0"] [data-source="mine-00000000000000ff"]')`;
  await until("!!" + list);
  await e(list + ".click()");
};
const access = "document.querySelector('[data-id=friend-vault]')";
try {
  await install(scene);
  await navigate("library=30");
  await size(1280, 800);
  await openList();
  await until(label(1) + ".includes('Play from Studio account')");
  assert.match(await e(label(3)), /No local audio/);
  await e(row(2) + ".dispatchEvent(new MouseEvent('dblclick',{bubbles:true}))");
  await until(label(2) + ".includes('Couldn’t load from Studio account')");
  assert.equal(await e("plays"), 2);
  assert.match(await e(label(1)), /Play from Studio account/);
  await shot("friend-rows");

  // One dead connection later the matched row is still there.
  await e("window.offline=true;window.dispatchEvent(new Event('online'))");
  await new Promise((done) => globalThis.setTimeout(done, 900));
  assert.match(await e(label(1)), /Play from Studio account/);
  await navigate("library=30&offline");
  await openList();
  await until(label(1) + ".includes('Couldn’t check friends’ Vaults')");
  await shot("friend-offline");

  await navigate("library=30");
  for (const button of [
    "document.querySelector('[data-id=cloud-playlists]')",
    "document.querySelector('[data-id=selecta-friends]')",
  ]) {
    await until("!!" + button);
    await e(button + ".click()");
  }
  await until("!!" + access);
  await e(access + ".click()");
  const choice = (group, name) =>
    `[...document.querySelectorAll('[aria-label="${group}"] button')].find(b=>b.textContent==='${name}')`;
  await until("!!" + choice("All friends", "Whole list"));
  await e(choice("Access for Third account", "Whole list") + ".click()");
  await until(
    choice("Access for Third account", "Whole list") +
      ".getAttribute('aria-pressed')==='true'",
  );
  assert.deepEqual(await e("writes"), [{ memberId: "c", mode: "browse" }]);
  assert.equal(
    await e(
      `[...document.querySelectorAll('[aria-label="All friends"] button')].map(b=>b.textContent).join()`,
    ),
    "Off,In their playlists,Whole list",
  );
  await shot("vault-access");
  console.log("friend rows passed");
} catch (error) {
  await shot("failed").catch(() => {});
  throw error;
} finally {
  await dispose();
}
