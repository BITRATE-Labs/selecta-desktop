import console from "node:console";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { openDesk } from "./view-fixture.mjs";
import { mock } from "./fake-desk.mjs";

const session = await openDesk("playlist-room");
const { call, e, key, shot, until } = session;

try {
  await session.install(`${mock}
{
  const {invoke}=window.__TAURI_INTERNALS__;
  const file = (n, row) => ({id:id(n),title:titles[n],artist:"Shared artist",key:"4A",marks:deck(n).marks,tagged:true,has_grid:true,room_row:String(row).padStart(16,"0")});
  let version=7, entries=[file(3,1),file(1,2),file(3,3),file(2,4)], before;
  window.asked=[];
  const list=()=>({op:"index",owner:"host",revision:version,offset:0,more:false,lists:[{key:"open",title:"Open crate",browse:true,preview:true,dj:true,download:false,contribute:true,organize:true}]});
  window.joinTogether=()=>{joinRoom();lent.push(list())};
  const settings={epoch:1,device:"",inRoom:true,rules:[],friends:[],lists:[{key:"mine-1",title:"Friday night"}],people:[{role:"host",name:"Alex"}]};
  window.__TAURI_INTERNALS__.invoke=async(cmd,a)=>{
    const req=a?.req;
    if(req?.cmd!=="sharing") return invoke(cmd,a);
    const reply=await invoke(cmd,a);
    if(req.action==="save") { asked.push(req); settings.rules=req.policy.rules; }
    if(req.action==="settings") reply.settings=structuredClone(settings);
    for(const event of reply.events) if(event.op==="page") event.tracks=structuredClone(entries);
    if(req.action==="edit"){
      asked.push(req);
      const {action,row,anchor,rows,after}=req.change;
      if(req.revision!==version) throw Error("Revision mismatch");
      if(action==="move"){
        const [t]=entries.splice(entries.findIndex(t=>t.room_row===row.row),1);
        entries.splice(entries.findIndex(t=>t.room_row===anchor.row)+Number(after),0,t);
      }
      if(action==="remove"){ before=entries;entries=entries.filter(t=>!rows.some(r=>r.row===t.room_row)); }
      if(action==="undo") entries=before;
      if(action==="append") entries.push(file(0,5));
      version++;
      lent.push({op:"edited",owner:"host",request:req.request,result:"saved"},list());
    }
    return reply;
  };
}`);
  await session.navigate("empty&library=12&shared");
  await until('document.querySelectorAll("[data-track]").length>3');
  await e("joinTogether()");
  const q = (s) => `document.querySelector(${JSON.stringify(s)})`;
  const click = async (s) => {
    await until(`!!${q(s)}`);
    await e(q(s) + ".click()");
    await delay(140);
  };
  const mouse = (type, pos, rest = {}) =>
    call("Input.dispatchMouseEvent", { type, ...pos, ...rest });
  const left = { button: "left", buttons: 1, clickCount: 1 };
  const spot = async (selector, part = 0.5) => {
    await until(`!!${q(selector)}`);
    return e(
      `(()=>{const el=${q(selector)};el.scrollIntoView({block:"nearest"});const r=el.getBoundingClientRect();return {x:r.left+Math.min(67,r.width/2),y:r.top+r.height*${part}}})()`,
    );
  };
  const press = async (s, button = "left") => {
    const a = await spot(s);
    await mouse("mousePressed", a, {
      button,
      buttons: button === "left" ? 1 : 2,
      clickCount: 1,
    });
    await mouse("mouseReleased", a, { button, buttons: 0, clickCount: 1 });
  };
  async function drag(from, to) {
    const a = await spot(from),
      b = await spot(to, 0.85);
    await mouse("mousePressed", a, left);
    await mouse("mouseMoved", { x: a.x + 10, y: a.y + 5 }, left);
    await mouse("mouseMoved", b, left);
    await delay(80);
    await mouse("mouseReleased", b, { ...left, buttons: 0 });
  }
  const from = '[data-pane="0"] ',
    pane = '[data-pane="1"] ';
  const row = (n) => pane + '.song[aria-posinset="' + n + '"]';
  const count = (n) =>
    until(`document.querySelectorAll('${pane}.song').length===${n}`);
  await click(pane + '[data-pick^="room-dj:host"]');
  await click(pane + `[data-source='room:["host","open"]']`);
  await count(4);
  await drag(row(3), row(4));
  await until("asked.length===1");
  assert.equal(await e("asked[0].change.row.row"), "0000000000000003");
  await until(`${q(row(4))}.dataset.track==id(3)`);
  await press(row(4), "right");
  await click('[data-id="remove-shared-rows"]');
  await click('[data-id="cancel-room-edit"]');
  assert.equal(await e("asked.length"), 1);
  await press(row(4));
  await key("Delete");
  await until('!!document.querySelector("[data-id=confirm-remove-rows]")');
  await shot("confirm");
  await click('[data-id="confirm-remove-rows"]');
  await count(3);
  assert.equal(await e("asked[1].change.rows[0].row"), "0000000000000003");
  await click('[data-id="undo"]');
  await count(4);
  assert.equal(await e("asked[2].change.removal===asked[1].request"), true);
  await drag(from + ".song", row(1));
  await until('!!document.querySelector("[data-id=room-add-share]")');
  await shot("share-track");
  await click('[data-id="room-add-share"]');
  await count(5);
  assert.equal(await e("asked[3].sharePlayback"), true);
  await press(from + '[data-source="mine-1"]', "right");
  await click('[data-id="share-list"]');
  await click('[aria-label^="Add tracks for Everyone here"]');
  await click('[aria-label^="Reorder & remove for Everyone here"]');
  await shot("permissions");
  await click(".sharingActions .primary");
  const rules = await e("asked.at(-1).policy.rules");
  assert.equal(rules.length, 1);
  assert.deepEqual(rules[0], {
    scope: "mine-1",
    audience: "here",
    browse: true,
    contribute: true,
    organize: true,
    download: false,
    dj: false,
    preview: false,
  });
  assert.deepEqual(session.edge.logs, []);
  console.log(
    "Shared playlist permissions, drag, confirmation, delete, undo and add passed",
  );
} catch (error) {
  await shot("failed");
  console.error(
    await e(
      'JSON.stringify({actions:asked?.map(q=>q.change?.action??q.action),dialog:document.querySelector("dialog[open]")?.innerText?.slice(0,200),toast:document.querySelector(".toast")?.innerText})',
    ),
  );
  throw error;
} finally {
  await session.dispose();
}
