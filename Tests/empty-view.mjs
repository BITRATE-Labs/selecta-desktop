// Every screen with nothing to list yet: signed out, empty, nothing found,
// loading and failed. A made-up account and desk, no website or audio files.
import assert from "node:assert/strict";
import console from "node:console";
import process from "node:process";
import { setTimeout as delay } from "node:timers/promises";
import { openDesk } from "./view-fixture.mjs";
import { mock } from "./fake-desk.mjs";

const fixture =
  mock +
  `
{
 const prior=__TAURI_INTERNALS__.invoke;
 const out={configured:false,lab:false,vault:false,pending:null};
 const all=["library:read","vault:read","vault:write","playlists:read","playlists:write","friends:read","friends:write"];
 const member={configured:true,lab:false,vault:true,pending:null,member:"self",name:"Test DJ",scopes:all};
 let me=ask.has("member")?member:out;
 if(ask.has("limited"))me={...member,vault:false,scopes:["playlists:read"],more:["vault:read","friends:read","library:read"]};
 const never=()=>new Promise(()=>{});
 const none={page:[],isDone:true};
 window.trouble=ask.get("trouble");
 Object.defineProperty(navigator,"clipboard",{value:{writeText:async()=>{}}});
 // The pane at a size of its own, whatever the decks leave.
 window.pane=(w,h)=>q(".crate").style.cssText=w?"position:fixed;z-index:99;left:0;top:0;width:"+w+"px;height:"+h+"px":"";
 window.approve=()=>{me=member;dispatchEvent(new Event("selecta-account-return"))};
 window.expire=()=>{me=out;window.trouble="Code expired";dispatchEvent(new Event("selecta-account-return"))};
 window.q=s=>document.querySelector(s);
 window.el=id=>q('[data-id="'+id+'"]');
 window.named=(name,from="button,summary,[role=menuitem]")=>[...document.querySelectorAll(from)].filter(b=>b.offsetWidth&&b.innerText.trim().startsWith(name)).at(-1);
 window.input=(el,val)=>{
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(el,val);
  el.dispatchEvent(new Event("input",{bubbles:true}));
 };
 const seen=el=>el.offsetWidth>0&&getComputedStyle(el).visibility!=="hidden";
 window.faults=()=>[...document.querySelectorAll(".emptyState,.signIn")].filter(seen).flatMap(box=>{
  const wide=[...box.querySelectorAll("button")].filter(b=>b.offsetWidth>340).map(b=>"stretched: "+b.innerText);
  const cut=box.scrollWidth>box.clientWidth+1?["cut off: "+box.innerText]:[];
  const a=box.getBoundingClientRect(),b=box.parentElement.getBoundingClientRect();
  const off=box.matches(".small,.trackFooter *,.settingsPage *")||Math.abs(a.left+a.right-b.left-b.right)<30?[]:["off centre: "+box.innerText];
  return [...wide,...cut,...off];
 }).concat([...document.querySelectorAll(".selecta:has(.emptyState[data-state=failed]) > .selError")].filter(seen).map(()=>"said twice"));
 const plan={whole:false,paused:false,uploads:[],downloads:[],playlists:[]};
 __TAURI_INTERNALS__.invoke=async(cmd,args)=>{
  const r=args?.req;
  if(cmd!=="request")return prior(cmd,args);
  if(r.cmd==="selecta"){
   const wait=ask.get("wait");
   if(r.op===wait)return never();
   switch(r.op){
    case "session":if(trouble==="session"&&!window.mended)throw Error("no");return me;
    case "account":if(trouble==="again"){me=out;throw "Sign in to Selecta again."}return me;
    case "sign_in":if(trouble==="offline")throw "Couldn’t reach Selecta. Check your internet connection.";
     window.trouble=undefined;return me={...out,pending:{code:"K7QX-M2RD"}};
    case "poll":if(window.trouble){const t=window.trouble;window.trouble=undefined;throw t}return me;
    case "cancel_sign_in":return me=out;
    case "open_page":case "allow":return null;
    case "groups":case "group":return none;
    case "list":if(trouble==="list")throw "Couldn’t reach Selecta. Check your internet connection.";return none;
    case "friends":case "friend_here":if(trouble==="friends")throw "Couldn’t reach Selecta. Check your internet connection.";
     return {me:{memberId:"self",displayName:"Test DJ"},hidden:false,friends:[],incoming:[],outgoing:[],met:[],blocked:[],link:"abc"};
   }
  }
  if(r.cmd==="selecta_vault"){
   if(r.op==="plan")return plan;
   if(r.op==="list"){if(ask.get("wait")==="vault")return never();if(trouble==="vault")throw "Couldn’t reach Selecta. Check your internet connection.";return {complete:true,folders:[]};}
   return {transfers:[],running:false};
  }
  if(r.cmd==="binding")return {session:{target:"",source:"",ticket:1,listening:false},ports:[],bindings:{},factory:{},flx:[]};
  if(r.cmd==="beatport"&&r.op==="music_status")return {roots:[],prefer:true,private:false,matches:0,compared:0,progress:{phase:"idle",total:0,done:0,checked:0,reused:0,unreadable:0,offline:[],error:"",run:0}};
  if(r.cmd==="takes"&&ask.get("wait")==="takes")return never();
  if(r.cmd==="library"&&ask.has("bare"))return {songs:[],demos:[],root:"",qa:"",generation:1,catalog:{local:{},playlists:[]},discovery:{personal:true,files:[]}};
  if(r.cmd==="beatport"&&r.op==="activity")return {account:{configured:true,signed:ask.has("bp"),signing:false,canRemember:true,remember:false,lab:false,window:true},waiting:[],history:[],scan:null,task:null,sync:{running:false,done:0,total:0,problems:[]}};
  return prior(cmd,args);
 };
}
`;
const desk = await openDesk(
  "empty",
  process.argv[2],
  process.argv[3] ? () => process.argv[3] : undefined,
);
const { install, navigate, until, e, shot, size, call } = desk;
const only = process.argv[4];
const press = async (what) => {
  await until(`!!(${what})&&!(${what}).disabled`);
  await e(`(${what}).click()`);
  await delay(150);
};
const id = (name) => press(`el("${name}")`);
const text = (name, from) =>
  press(`named(${JSON.stringify(name)}${from ? `,"${from}"` : ""})`);
const menu = async (top, name) => {
  await id("menu-" + top);
  await text(name, ".menuList button");
};
const source = (name) => press(`q('[data-source="${name}"]')`);
const seen = [];
async function screen(name, query, steps = [], sizes = [[1900, 900]]) {
  if (only && !new RegExp(only).test(name)) return;
  try {
    await size(...sizes[0]);
    await call("Page.navigate", { url: "about:blank" });
    await call("Storage.clearDataForOrigin", {
      origin: "http://127.0.0.1:" + desk.server.address().port,
      storageTypes: "local_storage",
    });
    await navigate(query + "&at=" + name);
    await until(`ask?.get("at")==="${name}"&&!!window.el?.("toggleLibrary")`);
    for (const step of steps) await step();
    await delay(350);
    for (const [w, h] of sizes) {
      await size(w, h);
      await delay(250);
      assert.deepEqual(await e("faults()"), [], `${name} ${w}x${h}`);
      await shot(name + (sizes.length > 1 ? `-${w}x${h}` : ""));
    }
    seen.push(name);
  } catch (error) {
    console.log(name, String(error.message ?? error).slice(0, 400));
    process.exitCode = 1;
  }
}
const cloud = () => id("toggleCloud");
const wide = [
  [1900, 900],
  [1000, 700],
];
async function cloudScreen(name, query, steps) {
  await screen("cloud-" + name, query, [
    ...steps,
    async () => {
      for (const [w, h] of [
        [1900, 260],
        [380, 700],
        [380, 260],
        [1900, 850],
      ]) {
        await e(`pane(${w},${h})`);
        await delay(120);
        assert.deepEqual(await e("faults()"), [], `${name} ${w}x${h}`);
        await shot(`pane-${w}x${h}-${name}`);
      }
      await e("pane()");
    },
  ]);
}
try {
  await install(fixture);
  const code = () => id("selecta-connect");
  const page = async () => {
    await id("selecta-page");
    await until('!!q(".signInWaiting .busyRing")');
  };
  await cloudScreen("out", "library=8", [cloud]);
  await cloudScreen("code", "library=8", [cloud, code]);
  await cloudScreen("waiting", "library=8", [cloud, code, page]);
  await cloudScreen("expired", "library=8", [
    cloud,
    code,
    page,
    () => e("expire()"),
    () => until('!!q(".signInProblem")'),
  ]);
  await cloudScreen("offline", "library=8&trouble=offline", [
    cloud,
    code,
    () => until('!!q(".signInProblem")'),
  ]);
  await cloudScreen("again", "library=8&member", [
    () => e('trouble="again"'),
    cloud,
    () => until('!!q(".signInProblem")'),
  ]);
  await cloudScreen("approved", "library=8&wait=list", [
    cloud,
    code,
    page,
    () => e("approve()"),
    () => until('!q(".signIn")'),
  ]);
  await cloudScreen("barred", "library=8&limited", [
    cloud,
    () => id("toggleFriends"),
    () => until('!!el("selecta-allow")'),
  ]);
  await screen("cloud-session", "library=8&trouble=session", [cloud]);
  await screen("cloud-limited", "library=8&limited", [cloud]);
  await screen("cloud-none", "library=8&member", [cloud]);
  await screen("cloud-listing", "library=8&member&wait=list", [cloud]);
  await screen("cloud-failed", "library=8&member&trouble=list", [cloud]);
  await screen("cloud-groups", "library=8&member", [
    cloud,
    () => id("selecta-groups"),
  ]);
  await screen("cloud-friends", "library=8&member", [
    cloud,
    () => id("toggleFriends"),
  ]);
  await screen("cloud-friends-failed", "library=8&member&trouble=friends", [
    cloud,
    () => id("toggleFriends"),
  ]);
  await screen("cloud-vault", "library=8&member", [
    cloud,
    () => id("selecta-vault"),
  ]);
  await screen("vault-out", "library=8", [() => source("vault")]);
  await screen("vault-empty", "library=8&member", [() => source("vault")]);
  await screen("vault-failed", "library=8&member&trouble=vault", [
    () => source("vault"),
  ]);
  await screen("vault-loading", "library=8&member&wait=vault", [
    () => source("vault"),
  ]);
  await screen("library-bare", "bare");
  await screen("library-search", "library=8", [
    () => until('!!q(".song")'),
    () => e('input(q(".search input"),"zzzz")'),
  ]);
  await screen("library-recommended", "library=8&empty", [
    () => source("recommended"),
  ]);
  await screen("panes-four", "library=8&member", [
    () => press(`q('[data-hint^="Four panes"],[aria-label="Four panes"]')`),
    () => source("vault"),
    () => delay(600),
  ]);
  await screen("recordings-none", "library=8", [() => id("takes")]);
  await screen("recordings-loading", "library=8&wait=takes", [
    () => id("takes"),
  ]);
  await screen("beatport", "library=8", [() => menu("Library", "Beatport")]);
  await screen("beatport-playlists", "library=8", [
    () => menu("Library", "Beatport"),
    () => id("bp-tab-lists"),
  ]);
  await screen("beatport-downloads", "library=8", [
    () => menu("Library", "Beatport"),
    () => id("bp-tab-queue"),
  ]);
  await screen("quick-none", "library=8", [
    () =>
      e(
        'void dispatchEvent(new KeyboardEvent("keydown",{key:"k",code:"KeyK",ctrlKey:true,bubbles:true}))',
      ),
    () => until('!!el("quick-find")'),
    () => e('input(el("quick-find"),"zzzzzz")'),
  ]);
  await screen("settings-none", "library=8", [
    () => menu("File", "Settings…"),
    () => e('input(el("settings-search"),"zzzz")'),
  ]);
  for (const [name, top, item] of [
    ["music-folders", "Library", "Music folders"],
    ["rekordbox", "Library", "Rekordbox"],
    ["music-libraries", "Library", "Music libraries"],
    ["import", "Library", "Import folders"],
    ["sharing", "Library", "Sharing"],
    ["vrdex", "Session", "VRDex"],
  ])
    await screen(name, "library=8", [() => menu(top, item)]);
  await screen("vrdex-sets", "library=8", [
    () => menu("Session", "VRDex"),
    () => text("My sets"),
  ]);
  await screen("midi", "library=8", [() => press("named('MIDI')")]);
  await screen("room", "library=8", [() => id("room")]);
  await screen("visuals", "library=8&visuals", [() => id("visuals")]);
  // A first start, from the name to the first track.
  const fresh = "fresh&bare&empty";
  const field = () => until('!!el("welcome-name")');
  const wizard = async () => {
    await field();
    await text("Customize");
  };
  const step = (n) => async () => {
    await wizard();
    await id("setup-wizard");
    for (let i = 1; i < n; i++) await text("Continue");
  };
  await screen("fresh-1-welcome", fresh, [field], wide);
  await screen("fresh-2-setup", fresh, [wizard], wide);
  for (let n = 1; n < 6; n++)
    await screen(
      "fresh-3-step-" + n,
      fresh,
      [step(n)],
      n === 5 ? wide : undefined,
    );
  const decks = async () => {
    await field();
    await text("Open decks");
    await delay(500);
  };
  await screen("fresh-4-decks", fresh, [decks], wide);
  await screen("fresh-4-first-track", "library=8&empty", [], wide);
  await screen("fresh-5-cloud", fresh, [decks, cloud], wide);
  await screen("fresh-6-music", fresh, [decks, () => text("Add music folder")]);
  await screen("fresh-7-room", fresh, [decks, () => id("room")]);
  await screen("fresh-8-midi", fresh, [decks, () => press("named('MIDI')")]);
  assert.ok(seen.length);
  console.log(seen.length + " screens");
} finally {
  await desk.dispose();
}
