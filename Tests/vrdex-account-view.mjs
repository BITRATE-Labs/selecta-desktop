// The connected VRDex account on the desk, and who the desk puts on Stage.
// Made-up profiles, no network. Run `npm run build` first.
import assert from "node:assert/strict";
import console from "node:console";
import { openDesk } from "./view-fixture.mjs";
import { mock } from "./fake-desk.mjs";

const { install, navigate, size, shot, e, until, dispose, edge } =
  await openDesk("vrdex-account");
const q = (s) => "document.querySelector(" + JSON.stringify(s) + ")";
const click = async (s) => {
  await until("!!" + q(s) + " && !" + q(s) + ".disabled");
  await e(q(s) + ".click()");
};
const text = () => e(q(".vrdexBox") + ".innerText");
const own = (n, name, more) => ({
  id: "p" + n,
  slug: "dj-" + n,
  name,
  type: "person",
  public: true,
  ...more,
});
try {
  await install(
    mock +
      `
    {
    const card="ab".repeat(24);
    window.calls2=[]; window.stage=[];
    window.account={member:"self",configured:true,vault:true,lab:false,stays:true,
      scopes:["friends:read","friends:write","vault:read"],
      vrdex:JSON.parse(sessionStorage.getItem("vrdex")??"null")};
    window.link=(v)=>{sessionStorage.setItem("vrdex",JSON.stringify(v));account.vrdex=v};
    if(ask.has("room")){
      joinRoom();
      const g=snap.room.group;
      g.settings.friend_cards=true;
      g.people[0].name="Altan"; g.people[1].name="Mossfall";
      g.people[0].profile={id:"p1",slug:"dj-1"};
      g.people[1].contact=card; g.people[1].profile={id:"claimed",slug:"claimed-dj"};
      snap.view.board.decks.forEach((d,i)=>{d.owner=i%2?"dj-2":"dj-1"});
    }
    const invoke=__TAURI_INTERNALS__.invoke;
    __TAURI_INTERNALS__.invoke=async(cmd,args)=>{
      const r=args?.req;
      if(r?.cmd==="visuals" && r.action==="djs"){stage.push(r.djs);return null}
      if(r?.cmd==="vrdex")return {id:"typed",slug:r.slug,profileType:"person",displayName:"Pasted DJ",updatedAt:1,trustLabel:"Unclaimed"};
      if(r?.cmd==="selecta"){
        calls2.push(r.op);
        if(["session","account","vrdex_refresh","profile"].includes(r.op))return structuredClone(account);
        if(r.op==="vrdex_choose"){link({...account.vrdex,chosen:r.profileId});return structuredClone(account)}
        if(r.op==="friend_vault_state")return {enabled:false,friends:[],defaultMode:"off"};
        if(r.op==="friend_room_identify")return {state:"new",displayName:"Mossfall",memberId:"theirs",vrdex:{id:"p7",slug:"moss-fall"}};
        return null;
      }
      if(r?.cmd==="selecta_vault" && r.op==="plan")return {paused:true,whole:false,uploads:[],downloads:[],playlists:[]};
      return invoke(cmd,args);
    };
    window.saved=()=>JSON.parse(localStorage.getItem("selecta.vrdex.profile.v1")??"null");
    }`,
  );
  await size(1280, 800);
  const open = async () => {
    await navigate("library=5");
    await click(".profileButton");
    await e(
      '[...document.querySelectorAll("#dj-profile button")].find(b=>b.innerText==="VRDex profile…").click()',
    );
    await click("[data-id=vrdex-person]");
  };

  await open();
  await until("!!" + q("[data-id=vrdex-connect]"));
  assert.match(await text(), /Connect VRDex/);
  await shot("vrdex-none");
  // The website may not offer VRDex yet. A pasted link keeps working.
  await e(`(()=>{const field=${q("[data-id=vrdex-input]")};
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(field,"vrdex.net/pasted-dj");
    field.dispatchEvent(new Event("input",{bubbles:true}))})()`);
  await click("[data-id=vrdex-find]");
  await click("[data-id=vrdex-use]");
  await until("saved()?.id==='typed'");
  await shot("vrdex-pasted");
  // Connected in the browser: the desk finds out by itself.
  await click("[data-id=vrdex-connect]");
  await e(
    `link(${JSON.stringify({ state: "connected", chosen: "p1", profiles: [own(1, "Altan"), own(4, "Night Shift", { type: "community" })] })});dispatchEvent(new Event("selecta-account-return"))`,
  );
  await until("saved()?.id==='p1'");
  assert.ok((await e("calls2")).includes("profile"));
  assert.ok(!(await e("!!" + q(".vrdexConnection input"))), "nothing to ask");
  assert.ok(!(await e("!!" + q("[data-id=vrdex-input]"))), "nothing to type");
  assert.match(await text(), /Altan[\s\S]*vrdex\.net\/dj-1/);
  await shot("vrdex-one");
  await click("[data-id=vrdex-sets]");
  assert.deepEqual(
    await e(
      `[${q("[data-id=vrdex-handle]")}.value,${q("[data-id=vrdex-handle]")}.readOnly]`,
    ),
    ["dj-1", true],
  );

  await e(
    `link(${JSON.stringify({ state: "connected", chosen: null, profiles: [own(1, "Altan"), own(2, "Altan & Friends"), own(3, "Side Project", { public: false })] })})`,
  );
  await open();
  await until(
    'document.querySelectorAll(".vrdexConnection input").length===3 && !saved()',
  );
  assert.ok(await e(q("[data-id=vrdex-choose-dj-3]") + ".disabled"));
  await shot("vrdex-several");
  await click("[data-id=vrdex-choose-dj-2]");
  await until("saved()?.id==='p2'");
  assert.ok(await e(q("[data-id=vrdex-choose-dj-2]") + ".checked"));

  await e('link({state:"reconnect",profiles:[],chosen:null})');
  await open();
  await until("!saved()");
  assert.match(await text(), /Reconnect VRDex/);
  await shot("vrdex-reconnect");

  // On Stage: names from the room, this DJ's own profile and a proven one.
  await navigate("library=5&visuals&room");
  await until('!!document.querySelector(".profileButton")');
  await e('dispatchEvent(new Event("stage-change"))');
  await until("stage.at(-1)?.[1]?.logo==='moss-fall/p7'");
  assert.deepEqual(
    (await e("stage.at(-1)")).map(({ name, logo }) => [name, logo]),
    [
      ["Altan", "dj-1/p1"],
      ["Mossfall", "moss-fall/p7"],
    ],
  );
  assert.equal(
    (await e("calls2")).filter((op) => op === "friend_room_identify").length,
    1,
  );
  assert.deepEqual(edge.logs, []);
  console.log("VRDex account states and Stage DJs passed.");
} finally {
  await dispose();
}
