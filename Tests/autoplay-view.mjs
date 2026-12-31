// A delayed file loads on the real library double-click handler. Stop/change
// mode while it's on the way. No other control may re-arm the old request.
import assert from "node:assert/strict";
import console from "node:console";
import { setTimeout as delay } from "node:timers/promises";
import { mock } from "./fake-desk.mjs";
import { openDesk } from "./view-fixture.mjs";

const { install, navigate, e, until, dispose, shot, size } =
  await openDesk("autoplay");
const scene =
  mock +
  `
snap.room.online=true;
const b=snap.view.board;
b.decks[0].fader=.28;
window.auto=()=>document.querySelector('footer [data-id=autoplay]');
window.row=i=>document.querySelectorAll('.crate .song[data-track]')[i];
window.loadItem=(i,shift=false)=>row(i).dispatchEvent(new MouseEvent(shift?"click":"dblclick",{bubbles:true,detail:shift?1:2,shiftKey:shift}));
const base=__TAURI_INTERNALS__.invoke;
window.moves=[];
window.controls=op=>moves.filter(c=>c.op===op);
window.land=(index=0)=>{
 const {side,id}=controls("select")[index], d=b.decks[side];
 Object.assign(d,{id,owner:snap.room.role,pos:0,length:48000*160,starts:0,rev:d.rev+2,playing:false});
 snap.token++;
};
window.nextMode=mode=>document.querySelector('[data-id=toolbar-'+mode+']').click();
__TAURI_INTERNALS__.invoke=async(cmd,a)=>{
 if(cmd==="request"&&a.req?.cmd==="control"){
   const c=a.req.change;
   moves.push(c);
   if(c.op==="play"){b.decks[c.side].playing=true;b.decks[c.side].starts++;snap.token++;}
   return null;
 }
 return base(cmd,a);
};
window.fit=()=>{
 const f=document.querySelector("footer[data-point=footer]");
 const r=auto().getBoundingClientRect();
 return [Math.max(0,f.scrollWidth-f.clientWidth),document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)?.closest("button")===auto()];
};
`;
const open = async (extra = "") => {
  await navigate("empty&library=12&" + extra);
  await until("!!window.row && !!row(1) && !!auto()");
};
const select = async (i = 0, shift = false) => {
  await e(`loadItem(${i},${shift})`);
  await until(`controls("select").length===${i + 1}`);
};
const quiet = async () => {
  await delay(300);
  assert.equal(await e('controls("play").length'), 0);
};
try {
  await install(scene);
  await open();
  await until('auto().ariaPressed==="true" && !auto().disabled');
  for (const width of [1440, 1280, 1120, 1024, 900, 820]) {
    await size(width, 780);
    await delay(85);
    assert.deepEqual(
      await e("fit()"),
      [0, true],
      "Autoplay must fit at " + width,
    );
    if (width === 1024) await shot("compact");
  }
  await size(1440, 900);
  await select();
  assert.equal(await e('!!controls("select")[0].mute_on_load'), false);
  await e("land()");
  await until('controls("play").length===1');
  const play = await e('controls("play")[0]');
  assert.ok(play.play_if_idle && play.rev === 3 && play.side === 0);
  assert.equal(play.id, await e('controls("select")[0].id'));
  await select(1);
  // Live Load mutes only when alignment succeeds (see smart-load-view).
  // Selection itself must never close an idle channel.
  assert.equal(await e('controls("select")[1].mute_on_load'), false);
  await e("land(1)");
  await delay(300);
  assert.equal(await e('controls("play").length'), 1);
  await shot("on");
  for (const id of ["stop-all", "unload-all"]) {
    await open();
    await select();
    await e('document.querySelector("[data-id=' + id + ']").click()');
    await e("land()");
    await quiet();
    assert.equal(
      await e("auto().ariaPressed"),
      "true",
      "cancel only the pending start",
    );
    await select(1);
    await e("land(1)");
    await until('controls("play").length===1');
  }
  await open();
  await select();
  await e("auto().click()");
  await until(
    'auto().ariaPressed==="false" && JSON.parse(localStorage.getItem("test.settings")).values["load.practicePlay"]===false',
  );
  await e("land()");
  await quiet();
  await open();
  await until('auto().ariaPressed==="false"');
  await select();
  await e("land();auto().click()");
  await quiet();
  await open();
  await until('auto().ariaPressed==="true"');
  await select();
  await e('nextMode("performance")');
  await until('auto().disabled && auto().ariaPressed==="false"');
  await e("land()");
  await quiet();
  await e('nextMode("practice")');
  await until('!auto().disabled && auto().ariaPressed==="true"');
  await quiet();
  await open();
  await select();
  await e("snap.view.board.decks[1].playing=true;snap.token++");
  await delay(220);
  await e("snap.view.board.decks[1].playing=false;land()");
  await quiet();
  await open();
  await select(0, true);
  await e("land()");
  await quiet();
  await open();
  await e("snap.view.phones.cue[0]=true;snap.token++");
  await delay(220);
  await select();
  await e("land()");
  await quiet();
  // The same alone in a room, and off once another DJ is there.
  const room = async () => {
    await open();
    await e(
      "joinRoom();snap.room.group.people.pop();b.decks.forEach(d=>{d.owner=null;d.rev=1});snap.token++",
    );
    await until("snap.room.role==='dj-1' && !auto().disabled");
  };
  await room();
  await select();
  await e("land()");
  await until('controls("play").length===1');
  assert.ok(await e('controls("play")[0].play_if_idle'));
  await open();
  await e("joinRoom();b.decks.forEach(d=>{d.owner=null;d.rev=1});snap.token++");
  await until("snap.room.role==='dj-1' && auto().disabled");
  await select();
  await e("land()");
  await quiet();
  console.log(
    "Autoplay starts one track. Mode changes, cue, competing Play and Shift stayed paused.",
  );
} finally {
  await dispose();
}
