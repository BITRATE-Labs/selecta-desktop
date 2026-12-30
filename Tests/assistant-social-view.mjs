// Isolated accounts and files exercise both paths through the built app.
import assert from "node:assert/strict";
import console from "node:console";
import { openDesk } from "./view-fixture.mjs";
import { scene, chatControls } from "./assistant-fixture.mjs";

const desk = await openDesk("assistant-social");
const { install, e, until, size, shot, dispose, edge } = desk;
const { q, click, send, done, toggle, confirm, boot, open } =
  chatControls(desk);
const social =
  scene +
  `
{
  const bridge=window.__TAURI_INTERNALS__, original=bridge.invoke;
  const member="test-owner", card="a4".repeat(24);
  const scopes=["friends:read","friends:write","vault:read","vault:write","playlists:read","playlists:write"];
  const person=(memberId,displayName)=>({memberId,displayName});
  const pal=person("friend-001","Studio account");
  const peer=person("visitor-002","Verified DJ");
  const incoming=person("requester-003","Guest account");
  const friends={me:person(member,"Test owner"),link:"local-only-code",friends:[pal],
    incoming:[{...incoming,requestId:"pending-123"}],outgoing:[]};
  if(ask.has("duplicates"))friends.friends.push(person("friend-004",pal.displayName));
  window.shareRows=[];
  window.signed=[];
  window.leave=()=>{snap.room.group.people[1].connected=false;snap.token++;};
  window.addGuest=()=>{
    joinRoom();
    snap.room.group.settings.friend_cards=true;
    Object.assign(snap.room.group.people[1],{name:"Room alias",contact:card});
    snap.token++;
  };
  if(ask.has("party"))addGuest();
  let plan={whole:false,paused:true,uploads:[],downloads:[],playlists:[]};
  let uploaded=!ask.has("upload");
  const own={folder:"Selecta",name:"Calibration One.wav",entry:"entry-local",file:"test-file",size:1800000,
    id:songs[0].id,here:true,shareable:true};
  const remote={name:"Fixture - Cloud Edit.wav",entry:"entry-other",file:"other-file",size:2200000,
    id:"e".repeat(64),here:false};
  const hidden={...remote,name:"Never return this.wav",entry:"private-entry",id:"a".repeat(64)};
  const listing=()=>({complete:true,folders:[
    {name:"Selecta",owner:null,entries:uploaded?[own]:[]},
    {name:"Shared tracks",owner:"Other account",entries:[remote]},
    {name:"Selecta private",owner:null,entries:[hidden]},
  ]});
  const access={all:"off",enabled:false,revision:5,version:0,index:null,
    friends:[{...pal,mode:"off",override:null,incoming:"off"}]};
  const record=(req)=>{writes.push(req);return req;};
  const crate={id:"cloud-001",ownerId:member,name:"Test crate",itemCount:0,revision:4,items:[],targets:[],canManage:true};
  if(ask.has("lockedCrate")){
    const ref={kind:"file",fileId:"test-file"};
    Object.assign(crate,{groupId:"test-group",itemCount:1,
      items:[{ref,entryId:"test-row",groupEntryId:"test-instance",fileSha:songs[2].id,sizeBytes:1000,position:0,available:true}],
      targets:[{ref,title:songs[2].title,artist:songs[2].artist}]});
  }
let unsigned=ask.has("unsigned"), waiting=false;
window.finishConnection=()=>{unsigned=false; waiting=false; window.dispatchEvent(new Event("selecta-account-return"));};
  bridge.invoke=async(cmd,a)=>{
    if(cmd!=="request")return original(cmd,a);
    const r=a.req;
    if(r.cmd==="selecta_vault"){
      if(r.member!==member)throw Error("Wrong Vault account");
      signed.push(r);
      if(r.op==="list")return listing();
      if(r.op==="plan"){
        if(r.edit){record(r);plan={...plan,...r.edit};}
        return plan;
      }
      if(r.op==="review")return {ready:r.ids.map(id=>({id,name:songs.find(t=>t.id===id).title,size:1800000})),skipped:[]};
      if(r.op==="keep"){
        record(r);
        if(ask.has("delay"))return {running:true,transfers:[]};
        uploaded=true;
        return {running:false,transfers:[]};
      }
      if(r.op==="status"){uploaded=true;return {running:false,transfers:[]};}
      if(r.op==="progress")return {running:false,bytes:0,total:0,failed:0};
      throw Error("Unexpected Vault op: "+r.op);
    }
    if(r.cmd!=="selecta")return original(cmd,a);
if(r.op==="sign_in") waiting=true;
if(r.op==="cancel_sign_in") waiting=false;
if(["session","sign_in","cancel_sign_in","poll"].includes(r.op)){
audit.push(r.op);
if(unsigned)return {configured:false,lab:false,vault:false,stays:true,pending:waiting?{code:"TEST ONLY"}:null};
      return {configured:true,member,lab:false,vault:true,stays:true,pending:null,
        scopes:ask.has("ordinary")?scopes:ask.has("readOnly")?["agent:chat","vault:read","friends:read"]:["agent:chat",...scopes]};
    }
    if(r.op.startsWith("assistant"))return original(cmd,a);
    if(r.member!==member)throw Error("Wrong account");
    signed.push(r);
    if(r.op==="friends")return friends;
    if(r.op==="friend_vault_state")return access;
    if(r.op==="friend_vault_set"){
      if(r.args.expectedRevision!==access.revision)throw Error("Wrong revision");
      record(r);access.revision++;return access;
    }
    if(r.op==="friend_room_update")return {};
    if(r.op==="friend_track_grants")return {page:shareRows,cursor:null};
    if(r.op==="friend_room_identify"){
      if(r.args.card!==card)throw Error("Wrong DJ");
      return {...peer,state:"new"};
    }
    if(r.op==="friend_track_identify")return incoming;
    if(r.op==="friend_track_share"){
      const {entryId,fileSha,target}=r.args;
      if(entryId!==own.entry||fileSha!==own.id||!uploaded)throw Error("Wrong copy");
      record(r);
      const shareId="grant-"+shareRows.length;
      shareRows.push({...target,entryId,shareId,filename:own.name});
      return {shareId};
    }
    if(r.op==="friend_track_revoke"){record(r);shareRows=[];return {revoked:true};}
    if(r.op==="friend_accept"||r.op==="friend_decline"||r.op==="friend_remove"||r.op==="friend_request"||r.op==="friend_room_request"){
      record(r);return friends;
    }
    if(r.op==="list")return {page:[crate],isDone:true};
    if(r.op==="get")return crate;
    if(r.op==="friend_grant"){record(r);return {};}
    throw Error("Unexpected account op: "+r.op);
  };
}
`;
const menu = "[data-id=share-track]",
  go = "[data-id=confirm-track-share]";
const shown = (selector) => until("!!" + q(selector));
async function rightClick(selector) {
  await shown(selector);
  await e(
    q(selector) +
      '.dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,cancelable:true,button:2,clientX:230,clientY:180}))',
  );
  await shown(".trackOptions");
}
async function picker(selector = ".waveName") {
  await rightClick(selector);
  await shown(menu);
  await click(menu);
  await shown(".shareTrack [data-id=share-friend]");
}
async function approval(expected, apply = true) {
  await shown(confirm);
  assert.ok(
    (await e('document.querySelector(".askConfirm").innerText')).includes(
      expected,
    ),
  );
  await click(apply ? confirm : ".askConfirm button");
}
const run = async (message, tools, expected, auto = false) => {
  await send(message, tools + ',final("Result ' + expected + '")');
  if (!auto) await approval(expected);
  await done("Result " + expected);
};
const findFriend = 'tool("people",{kind:"friend"})';
const select = 'tool("search",{query:"Calibration One"})';
async function signInForTrack() {
  await boot("ordinary&unsigned&upload");
  await size(920, 620);
  await rightClick(".waveName");
  await shown(menu);
  await click(menu);
  await shown("[data-id=selecta-connect]");
  const name = await e(q(".shareCredit b") + ".textContent");
  assert.ok(name);
  assert.equal(await e("signed.length + writes.length"), 0);
  await shot("share-sign-in");
  await click("[data-id=selecta-connect]");
  await shown(".shareTrack [data-id=selecta-code]");
  assert.equal(await e("signed.length + writes.length"), 0);

  await click("[data-id=selecta-cancel]");
  await shown(".shareTrack [data-id=selecta-connect]");
  assert.equal(await e("signed.length + writes.length"), 0);
  assert.equal(await e(q(".shareCredit b") + ".textContent"), name);
  await click("[data-id=selecta-connect]");
  await shown(".shareTrack [data-id=selecta-code]");
  await e("finishConnection()");
  await shown(".shareTrack [data-id=share-friend]");
  assert.equal(await e(q(".shareCredit b") + ".textContent"), name);
  await click("[data-id=share-friend]");
  await shown(go + ":enabled");
  assert.equal(await e(q(go) + ".textContent"), "Upload and share");
  await click("[data-id=close-share]");
  assert.equal(await e("writes.length"), 0);
}

try {
  await install(social);

  await signInForTrack();
  await boot("ordinary&party");
  await size(1100, 720);
  await picker();
  assert.equal(await e("!!" + q(toggle)), false);
  assert.equal(await e('signed.some(r=>r.op==="friend_room_identify")'), false);
  assert.equal(
    await e('document.querySelector("[data-id=share-friend] bdi").textContent'),
    "Studio account",
  );
  await shot("share-people");
  await click("[data-id=share-dj]");
  await shown(go + ":enabled");
  await shot("share-confirm-room");
  assert.match(await e(q(".shareCheck") + ".innerText"), /Verified DJ/);
  assert.match(await e(q(".shareCheck") + ".innerText"), /Room alias/);
  assert.equal(await e("writes.length"), 0);
  await click(go);
  await until(
    '!!document.querySelector(".shareTrack [role=status]")?.innerText.includes("Shared with")',
  );
  assert.deepEqual(await e("writes[0].args.target"), {
    memberId: "visitor-002",
    displayName: "Verified DJ",
    proof: { card: "a4".repeat(24) },
  });
  await click(".shareRow button");
  await click("[data-id=revoke-track]");
  await until("shareRows.length===0");
  await click("[data-id=close-share]");
  await boot("ordinary&duplicates");
  await picker();
  const names = await e(
    'Array.from(document.querySelectorAll("[data-id=share-friend] bdi"),b=>b.textContent)',
  );
  assert.equal(new Set(names).size, 2);
  await boot("ordinary&party&upload&delay");
  await picker();
  await click("[data-id=share-dj]");
  await shown(go + ":enabled");
  await click(go);
  await until('writes.some(r=>r.op==="keep")');
  await e("leave()");
  await until('!!document.querySelector(".shareTrack [role=alert]")');
  assert.deepEqual(await e("writes.map(r=>r.op)"), ["keep"]);
  await boot("ordinary&upload");
  await picker();
  await click("[data-id=share-friend]");
  await shown(go + ":enabled");
  assert.equal(await e(q(go) + ".textContent"), "Upload and share");
  await click(go);
  await until("shareRows.length===1");
  assert.deepEqual(await e("writes.map(r=>r.op)"), [
    "keep",
    "friend_track_share",
  ]);
  await boot("readOnly");
  await rightClick(".waveName");
  assert.equal(await e("!!" + q(menu)), false);
  await boot("lockedCrate");
  await open();
  await send(
    "Which tracks are in this list?",
    'tool("cloud_playlists",{action:"list"}),tool("cloud_playlists",{action:"contents",playlist:"c1"}),final("Checked the list.")',
  );
  await done("Checked the list.");
  assert.deepEqual(await e("asked.at(-1).context.results.at(-1).result.rows"), [
    { position: 1, unavailable: true },
  ]);
  await boot("cloud");
  await open();
  // Routine management runs immediately. Granting access and removals still ask.
  await click("[data-id=assistant-mode-auto]");
  await until(q("[data-id=assistant-mode-auto]") + '.ariaPressed==="true"');
  await run(
    "Accept the incoming request",
    'tool("people",{kind:"incoming"}),tool("friend",{action:"accept",person:"u1"})',
    "Accept friend request",
    true,
  );
  assert.equal(await e("writes.at(-1).requestId"), "pending-123");
  await send(
    "Remove my friend",
    findFriend + ',tool("friend",{action:"remove",person:"u1"})',
  );
  await approval("Remove friend", false);
  await done("Cancelled");
  assert.equal(await e("writes.length"), 1);
  await run(
    "Request https://trackselecta.com/friend/test-opaque-id",
    'tool("people",{kind:"link"}),tool("friend",{action:"request",person:"u1"})',
    "Send a friend request",
    true,
  );
  assert.equal(await e("writes.at(-1).code"), "test-opaque-id");
  await run(
    "Let that friend play matches",
    findFriend +
      ',tool("friend_access",{action:"set",person:"u1",mode:"matches"})',
    "Change Vault playback",
  );
  assert.deepEqual(await e("writes.at(-1).args.change"), {
    memberId: "friend-001",
    mode: "matches",
  });
  await run(
    "Download Cloud Edit",
    'tool("vault",{}),tool("transfer",{action:"download",files:["v2"]})',
    "Download to this computer",
    true,
  );
  assert.deepEqual(await e("writes.at(-1).edit.downloads"), ["entry-other"]);
  await run(
    "Upload Calibration Two",
    'tool("search",{query:"Calibration Two"}),tool("transfer",{action:"upload",tracks:["t2"]})',
    "Upload to your Vault",
    true,
  );
  assert.deepEqual(await e("writes.at(-1).edit.uploads"), ["2".repeat(64)]);
  await run(
    "Share Calibration One with my friend",
    findFriend +
      "," +
      select +
      ',tool("share_track",{action:"share",person:"u1",track:"t1"})',
    "Share a download",
  );
  assert.equal(await e("writes.at(-1).args.target.memberId"), "friend-001");
  await run(
    "Remove their download",
    'tool("share_track",{action:"list"}),tool("share_track",{action:"revoke",grant:"g1"})',
    "Remove download access",
  );
  assert.equal(await e("writes.at(-1).args.shareId"), "grant-0");
  await run(
    "Give my friend view access to Test crate",
    findFriend +
      ',tool("cloud_playlists",{action:"list"}),tool("cloud_playlists",{action:"share",playlist:"c1",person:"u1"})',
    "Share playlist for viewing",
  );
  assert.equal(await e("writes.at(-1).expectedRevision"), 4);
  await send("Search one", select + ',final("One track",["t1"])');
  await done("One track");
  await picker(".askTrack");
  await size(760, 540);
  await shot("share-from-chat");
  await click("[data-id=close-share]");
  for (const value of [
    "test-opaque-id",
    "friend-001",
    "entry-local",
    "entry-other",
    "pending-123",
    "private-entry",
    "Never return this",
    "local-only-code",
    "grant-0",
    "e".repeat(64),
  ]) {
    assert.equal(
      await e("JSON.stringify(asked).includes(" + JSON.stringify(value) + ")"),
      false,
      value,
    );
  }
  assert.equal(
    await e('JSON.stringify(localStorage).includes("test-opaque-id")'),
    false,
  );
  console.log(
    "Sign-in, sharing, grant removal, room departure, transfers, friend actions and playlist permissions passed.",
  );
} catch (error) {
  console.log(
    await e(
      '[window.writes?.map(r=>r.op),window.signed?.slice(-4).map(r=>r.op),document.querySelector(".shareTrack")?.innerText,document.querySelector(".askPanel")?.innerText.slice(-450),window.asked?.at(-1)?.context.results.slice(-2)]',
    ),
  );
  console.log(edge.logs.slice(-4));
  await shot("social-failure");
  throw error;
} finally {
  await dispose();
}
