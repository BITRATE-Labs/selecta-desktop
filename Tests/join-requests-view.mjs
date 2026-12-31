// Requests to DJ while four decks play. Nothing may cover a deck, take the
// keyboard or let a click meant for one person answer another.
import assert from "node:assert/strict";
import console from "node:console";
import { setTimeout as delay } from "node:timers/promises";
import { mock } from "./fake-desk.mjs";
import { openDesk } from "./view-fixture.mjs";

const { install, navigate, size, until, e, shot, edge, dispose } =
  await openDesk("join-requests");
const scene =
  mock +
  `
  joinRoom();
  window.g=snap.room.group;
  window.me=g.people[0];
  g.settings.requests=true;
  window.refresh=()=>{snap.token++;dispatchEvent(new Event("desk-changed"))};
  const fan=(n,name,profile)=>({...g.people[1],role:"dj-"+n,name,access:"listener",...(profile&&{profile})});
  g.people.push(fan(3,"Mira",{id:"p1",slug:"alex"}),fan(4,"A very long name for one"),fan(5,"Jonas"),fan(6,"Kit"),fan(7,"Noor"));
  window.waiting=(...n)=>{g.requests=n.map(i=>"dj-"+i);refresh()};
  snap.view.board.decks.forEach((d,i)=>{if(i<4)Object.assign(d,{playing:true,owner:i%2?"dj-2":"dj-1"})});
  window.moves=[];
  const inner=window.__TAURI_INTERNALS__.invoke;
  window.__TAURI_INTERNALS__.invoke=async(cmd,a)=>{
    if(cmd==="caption"){moves.push(a.action);return false}
    const c=a?.req?.cmd==="manage"&&a.req.change;
    if(c&&["answer","forgive","nevers"].includes(c.action)){
      moves.push(c);
      if(c.action==="answer")waiting(...g.requests.filter(r=>r!==c.target).map(r=>+r.slice(3)));
      return null;
    }
    return inner(cmd,a);
  };
  window.box=()=>[...document.querySelectorAll(".joinRequests")].find(x=>x.offsetWidth);
  window.rows=()=>box()?[...box().querySelectorAll("li:not(.joinMore)")].map(x=>x.innerText.replace(/\\s+/g," ").trim()):[];
  window.button=(id,name)=>[...box().querySelectorAll("[data-id="+id+"]")].find(b=>!name||b.closest("li").innerText.includes(name));
  window.covered=()=>{
    const r=box().getBoundingClientRect();
    return [...document.querySelectorAll(".deck,.mixer,.lanes,[data-band=desk]")].filter(x=>{
      const d=x.getBoundingClientRect();
      return d.width&&r.left<d.right-1&&r.right>d.left+1&&r.top<d.bottom-1&&r.bottom>d.top+1;
    }).map(x=>x.className||x.dataset.band);
  };
  window.cut=()=>{
    const r=box().getBoundingClientRect();
    const inside=r.left>=0&&r.top>=0&&r.right<=innerWidth&&r.bottom<=innerHeight;
    return [...(inside?[]:["outside"]),...[...box().querySelectorAll("button")].filter(b=>{
      const q=b.getBoundingClientRect(), hit=document.elementFromPoint(q.x+q.width/2,q.y+q.height/2);
      return b.scrollWidth>b.clientWidth+1||!b.contains(hit);
    }).map(b=>b.innerText)];
  };
`;
// Longer than the pause that ignores a click after the list moved.
const settled = () => delay(420);
const answers = () => e("moves.filter(m=>m.action==='answer')");
const press = async (id, name) => {
  await settled();
  await e(
    `button(${JSON.stringify(id)},${JSON.stringify(name ?? "")}).click()`,
  );
};

try {
  await install(scene);
  await navigate("playing&library=30&decks=4");
  await until("!!document.querySelector('.deck') && !!window.box");
  await e("document.activeElement?.blur()");
  for (const [width, height] of [
    [1366, 768],
    [1920, 1080],
  ]) {
    await size(width, height);
    await e("waiting(3)");
    await until("rows().length===1");
    for (const who of [[3], [3, 4, 5], [3, 4, 5, 6, 7]]) {
      await e(`waiting(${who})`);
      await until(`rows().length===${Math.min(3, who.length)}`);
      await delay(250);
      assert.deepEqual(await e("covered()"), [], "over a deck at " + width);
      assert.deepEqual(await e("cut()"), [], "cut at " + width);
      assert.equal(await e("document.activeElement===document.body"), true);
      await shot(`join-${who.length}-${width}`);
    }
    // The oldest stays where it was when others arrive.
    assert.match((await e("rows()")).at(-1), /^\S* ?Mira asks to DJ/);
    await press("never-request", "Mira");
    await until("!!button('never-confirm')");
    assert.deepEqual(await answers(), [], "Never asks once more");
    assert.deepEqual(await e("cut()"), []);
    await shot("join-never-" + width);
    await e("button('never-cancel').click()");
    await until("!button('never-confirm')");
  }
  assert.equal(
    await e("box().querySelector('.joinMore').innerText"),
    "2 more waiting",
  );

  await press("never-request", "Mira");
  await until("!!button('never-confirm')");
  await e("button('never-confirm').click()");
  await until("!rows().some(r=>r.includes('Mira'))");
  // Another host answered: the click that was on its way hits nobody.
  await settled();
  await e("waiting(5,6,7)");
  await until("rows().at(-1).includes('Jonas')");
  await e("button('accept-request','Jonas').click()");
  await press("accept-request", "Jonas");
  await until("rows().at(-1).includes('Kit')");
  await press("decline-request", "Kit");
  await until("rows().length===1");
  assert.deepEqual(await answers(), [
    { action: "answer", target: "dj-3", accept: false, never: true },
    { action: "answer", target: "dj-5", accept: true, never: false },
    { action: "answer", target: "dj-6", accept: false, never: false },
  ]);

  // The decks have the whole window: the title bar is left.
  await e("waiting(3,4,5)");
  await e("document.querySelector('.librarySwitch button').click()");
  await until(
    "!!document.querySelector('.crate.away') || !document.querySelector('.crate')",
  );
  await delay(400);
  for (const width of [1366, 1920]) {
    await size(width, 900);
    await until("rows().length===1");
    assert.deepEqual(await e("covered()"), []);
    assert.deepEqual(await e("cut()"), []);
    await shot("join-bar-" + width);
  }
  await e("document.querySelector('.librarySwitch button').click()");

  // Who may answer: the owner, a moderator and the leader.
  const sees = async (access, leader, yes) => {
    await e(
      `me.access=${JSON.stringify(access)};g.timing.leader=${JSON.stringify(leader)};refresh()`,
    );
    await until(`!!box()===${yes}`);
  };
  await sees("member", null, false);
  await sees("member", "dj-1", true);
  await sees("moderator", null, true);
  await sees("listener", null, false);
  await sees("owner", null, true);

  // The taskbar only for somebody new, and only behind another window.
  await e("waiting();moves.length=0;document.hasFocus=()=>false");
  await until("!box()");
  await e("waiting(3)");
  await until("moves.includes('attention')");
  await e("waiting(3,4)");
  await until("moves.filter(m=>m==='attention').length===2");
  await e("document.hasFocus=()=>true;waiting(3,4,5)");
  await until("rows().length===3");
  assert.equal(await e("moves.filter(m=>m==='attention').length"), 2);

  // The owner's computer brings its list, keeps the room's, and undoes one.
  await e("waiting();g.timing.generation++;refresh()");
  await until("moves.some(m=>m.action==='nevers')");
  const { list } = await e("moves.find(m=>m.action==='nevers')");
  assert.match(list.scope, /^[0-9a-f]{64}$/);
  await e(`g.nevers={scope:${JSON.stringify(list.scope)},
    people:[{id:"${"a".repeat(64)}",name:"Mira",at_ms:1.79e12}]};refresh()`);
  await until(
    "(localStorage.getItem('selecta-never-ask')??'').includes('Mira')",
  );
  await e("document.querySelector('header button.room').click()");
  await until("!!document.querySelector('[data-id=room-settings]')");
  await e(`document.querySelectorAll("[data-id=room-settings],[data-id=never-list]").forEach(d=>d.open=true);
    document.querySelector("[data-id=never-list]").scrollIntoView({block:"center"})`);
  await delay(200);
  await shot("join-never-list");
  await e(`document.querySelector("[data-id=never-list] li button").click()`);
  await until(
    "moves.some(m=>m.action==='forgive'&&m.id==='" + "a".repeat(64) + "')",
  );
  await e("g.nevers={scope:'" + "b".repeat(64) + "',people:[]};refresh()");
  await delay(150);
  assert.ok(
    await e("localStorage.getItem('selecta-never-ask').includes('Mira')"),
  );
  assert.deepEqual(edge.logs, []);
  console.log(
    "Requests to DJ: place, answers, Never, title bar and list passed.",
  );
} finally {
  await dispose();
}
