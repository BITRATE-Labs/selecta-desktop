// One synthetic room, no account or library permission changes outside the fixture.
import assert from "node:assert/strict";
import console from "node:console";
import { setTimeout as delay } from "node:timers/promises";
import { openDesk } from "./view-fixture.mjs";
import { mock } from "./fake-desk.mjs";

const { navigate, e, shot, until, install, dispose, size } =
  await openDesk("privacy");
const source =
  mock +
  `
{
  let serial=0, sharing=false;
  window.actions=[];
  window.enter=(access,ask=true)=>{
    joinRoom();
    const g=snap.room.group;
    g.settings.ask_library=ask;
    g.people[0].access=access;
    serial++;
    sharing=false;
    window.dispatchEvent(new Event("desk-changed"));
  };
  window.updateRoom=(access,ask)=>{
    const g=snap.room.group;
    g.people[0].access=access;
    g.settings.ask_library=ask;
    snap.token++;
    window.dispatchEvent(new Event("desk-changed"));
  };
  window.locked=()=>window.dispatchEvent(new CustomEvent("share-edit",{
    detail:{song:{...songs[0],privateTrack:true},i:0,invite:snap.room.invite,before:1}
  }));
  const {invoke}=window.__TAURI_INTERNALS__;
  window.__TAURI_INTERNALS__.invoke=async(cmd,a)=>{
    const q=a?.req;
    if(q && ["privacy","control","manage"].includes(q.cmd))actions.push(q);
    if(q?.cmd!=="sharing") return invoke(cmd,a);
    if(q.action!=="poll")actions.push(q);
    if(q.action==="room_share"){
      if(q.room!==serial)throw Error("Stale room");
      sharing=q.enabled;
    }
    const lists=[{key:"mine-main",title:"Late shift",entries:21},
      {key:"ref-alt",title:"Late shift",folder:["Imported","Autumn"],entries:33},
      ...Array.from({length:600},(_,i)=>({key:"mine-"+i,title:"Session "+i,entries:i}))];
    const settings={epoch:1,rules:[],friends:[],people:[],device:"",lists};
    return {room:serial,roomShare:sharing,people:[],events:[],settings,
      reviewDownloads:q.action==="save"&&!q.confirmDownloads};
  };
}`;
const find = (id) => "document.querySelector('[data-id=\"" + id + "\"]')";
const click = async (id) => {
  await until(find(id) + " && !" + find(id) + ".disabled");
  await e(find(id) + ".click()");
};
const close = async () => {
  await e("document.querySelector('dialog [aria-label=\"Close\"]').click()");
  await until('!document.querySelector("dialog[open]")');
};
const invite = find("room-library-accept");
async function personal() {
  await e('enter("listener")');
  await delay(450);
  assert.equal(await e("!!" + invite), false);
  await e('updateRoom("member",true)');
  await until("!!" + invite);
  await shot("personal-invite");
  await click("room-library-decline");
  await e('updateRoom("member",false)');
  await delay(200);
  await e('updateRoom("member",true)');
  await delay(300);
  assert.equal(await e("!!" + invite), false);
  assert.equal(await e('actions.some(q=>q.action==="room_share")'), false);
  await click("room");
  const option = find("room-library");
  await until("!!" + option);
  assert.equal(await e("!!" + find("room-ask-library")), false);
  await click("room-library");
  await until(option + ".checked");
  await shot("personal-status");
  await close();
  await e('enter("member")');
  await click("room-library-accept");
  await until("!" + invite);
  // The owner asks joining DJs. A startup room must not ask its own host.
  await e('enter("owner")');
  await delay(450);
  assert.equal(await e("!!" + invite), false);
  await click("room");
  await until("!!" + find("room-ask-library"));
  await click("room-library");
  await until(option + "?.checked");
  await shot("owner-and-personal");
  await close();
  assert.deepEqual(
    await e('actions.filter(q=>q.action==="room_share").map(q=>q.room)'),
    [1, 2, 3],
  );
}

async function privateTrack() {
  const reveal = find("share-track-title");
  for (const show of [false, true, false]) {
    await e("locked()");
    await until("!!" + reveal);
    assert.equal(await e(reveal + ".checked"), false);
    if (show) await click("share-track-title");
    else await shot("private-once");
    await click("share-once");
    await until("!" + reveal);
  }
  assert.deepEqual(
    await e("actions.filter(q=>q.allowRoom).map(q=>q.showTitle)"),
    [false, true, false],
  );
  assert.equal(await e('actions.some(q=>q.cmd==="privacy")'), false);
}

async function scopePicker() {
  const scope = find("sharing-scope");
  const search = `document.querySelector('.sharingScope [role="combobox"]')`;
  const key = async (key) =>
    e(
      `${search}.dispatchEvent(new KeyboardEvent("keydown",{key:${JSON.stringify(key)},bubbles:true,cancelable:true}))`,
    );
  await click("sharing-scope");
  await until(`document.activeElement===${search}`);
  assert.ok(
    await e(
      `document.querySelectorAll('.sharingScope [role="option"]').length<=10`,
    ),
  );
  await shot("share-playlists");
  await e(
    `(()=>{const field=${search};Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(field,"autumn late");field.dispatchEvent(new Event("input",{bubbles:true}))})()`,
  );
  await until(
    `document.querySelectorAll('.sharingScope [role="option"]').length===1`,
  );
  await key("Enter");
  await until(`document.activeElement===${scope}&&!${search}`);
  assert.match(
    await e(scope + ".textContent"),
    /Late shift.*Autumn.*33 tracks/,
  );
  assert.equal(
    await e(`!!document.querySelector('[aria-label^="Add tracks for"]')`),
    false,
  );
  await click("sharing-scope");
  await key("Home");
  await key("ArrowDown");
  await key("Enter");
  await until(`!!document.querySelector('[aria-label^="Add tracks for"]')`);
  await click("sharing-scope");
  await key("Escape");
  await until(`document.activeElement===${scope}&&!${search}`);
  assert.match(await e(scope + ".textContent"), /21 tracks/);
  await click("sharing-scope");
  await key("Home");
  await key("Enter");
  await until(`${scope}.textContent==="All tracks"`);
  assert.ok(await e('!actions.some(q=>q.action==="save")'));
}
async function download() {
  await e(
    'window.dispatchEvent(new CustomEvent("selecta-sharing",{detail:"all"}))',
  );
  const grant =
    "document.querySelector('input[aria-label^=\"Download for All room DJs\"]')";
  await until("!!" + grant);
  await scopePicker();
  await e(grant + ".click()");
  const save = 'document.querySelector(".sharingPanel .primary")';
  await e(save + ".click()");
  await until("!!" + find("allow-downloads"));
  await shot("download-review");
  await e('document.querySelector(".sharingActions button").click()');
  await until(grant + "?.checked");
  assert.equal(await e("actions.some(q=>q.confirmDownloads)"), false);
  await e(save + ".click()");
  await click("allow-downloads");
  await until('!document.querySelector(".downloadRules")');
  assert.deepEqual(
    await e('actions.filter(q=>q.action==="save").map(q=>q.confirmDownloads)'),
    [false, false, true],
  );
}

try {
  await install(source);
  await size(1366, 768);
  await navigate("empty&library=15");
  await until('document.querySelectorAll("[data-track]").length>3');
  await personal();
  await privateTrack();
  await download();
  console.log(
    "Listener, DJ, owner, room switches, one-time labels, download review and Back passed",
  );
} finally {
  await dispose();
}
