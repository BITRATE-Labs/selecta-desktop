// Real room panels, deterministic account and relay. No external network.
import assert from "node:assert/strict";
import process from "node:process";
import {
  installDesk,
  openWindow,
  viewFixture,
  waitForDesk,
} from "./view-fixture.mjs";
import { mock } from "./fake-desk.mjs";

const suite = viewFixture("room-social", process.argv[2]);
const { server, edge, call, e, shot } = await openWindow(suite);
const until = waitForDesk(edge, { log: true, picture: "room-social-timeout" });
const q = (s) => "document.querySelector(" + JSON.stringify(s) + ")";
const click = async (s) => {
  await until("!!" + q(s) + " && !" + q(s) + ".disabled");
  await e(q(s) + ".click()");
};
try {
  await installDesk(
    call,
    mock +
      `
    {
    const alone=ask.has("solo");
    const me={member:"self",configured:true,vault:true,lab:false,stays:true,
       scopes:["friends:read","friends:write","vault:read","vault:write","library:read"]};
    const offered="a".repeat(48);
    const id="0000000001".padEnd(64,"1");
    const heard=window.heard=[];
    const cloud=window.cloud=[];
    const invoke=__TAURI_INTERNALS__.invoke;
    if(!alone){
      joinRoom();
      const g=snap.room.group;
      Object.assign(g.settings,{friend_cards:true,listed:"Listener code off"});
      g.people[1].contact=offered;
    }
    __TAURI_INTERNALS__.invoke=async(cmd,args)=>{
      const r=args?.req;
      if(r?.cmd==="selecta"){
        if(["session","account"].includes(r.op))return me;
        if(r.op==="friend_vault_state")return {enabled:false,friends:[],defaultMode:"off"};
        if(r.op.startsWith("friend_room_")){
          if(r.member!=="self")throw Error("Wrong member");
          cloud.push(structuredClone(r));
          if(r.op.endsWith("_list"))return [{code:"000001",title:"Test room",djs:1,listeners:4,displayName:"Host"}];
          if(r.op.endsWith("_identify") && r.args.card===offered)return {state:"new",displayName:"Account name",memberId:"theirs"};
          return null;
        }
      }
      if(r?.cmd==="selecta_vault" && r.op==="plan")return {paused:true,whole:false,uploads:[],downloads:[],playlists:[]};
      if(r?.cmd==="public_rooms")return r.code==="000001"?[{name:"Test room",room:id,invite:"listen/fixture"}]:[];
      if(r?.cmd==="join"){heard.push(r.invite);return null;}
      if(r?.cmd==="manage"){
        const c=r.change,g=snap.room.group;
        if(c.action==="listener_code"){
          snap.room.public_id=id; g.settings.listed=c.name?"Listener code active":"Listener code off";
        }
        if(c.action==="contact")g.people[0].contact=c.card;
        snap.token++;
        return null;
      }
      return invoke(cmd,args)
    };
    }
  `,
    1280,
    800,
  );
  const open = async (param) => {
    await call("Page.navigate", {
      url: `http://127.0.0.1:${server.address().port}/index.html?library=20${param}`,
    });
    await click("[data-id=room]");
  };
  await open("");
  await until("!!snap.room.group.people[0].contact");
  await click('[data-manage="dj-2"]');
  await click("[data-id=add-dj-friend]");
  await until(
    'document.querySelector(".confirmDJ")?.textContent.includes("Account name")',
  );
  assert(!(await e('cloud.some(c=>c.op.endsWith("_request"))')));
  await shot("confirm-friend");
  await click("[data-id=send-friend-request]");
  await until(
    'document.querySelector(".djOptions")?.textContent.includes("Request sent")',
  );
  assert.deepEqual(await e('cloud.find(c=>c.op.endsWith("_request")).args'), {
    card: "a".repeat(48),
    memberId: "theirs",
  });
  await click("[data-id=all-djs]");
  await e(q("[data-id=room-settings]") + ".open=true");
  await click("[data-id=start-friends]");
  await until('cloud.some(c=>c.args.listing?.code==="000001")');
  await click("[data-id=start-friends]");
  await until("cloud.at(-1).args.listing===null");
  await open("&solo");
  await until('!!document.querySelector(".friendRooms button[aria-label]")');
  await shot("friend-rooms");
  await click(".friendRooms button[aria-label]");
  await click("[data-id=confirm-room-switch]");
  await until("heard.length===1");
  assert.deepEqual(await e("heard"), ["listen/fixture"]);
  assert.deepEqual(edge.logs, []);
} finally {
  await suite.removeWithRetries(edge, server);
}
