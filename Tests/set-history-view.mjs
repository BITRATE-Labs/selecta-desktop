// The mixer stays mounted while ending a set or reading older tracklists.
import assert from "node:assert/strict";
import { mock } from "./fake-desk.mjs";
import { openDesk } from "./view-fixture.mjs";

const { install, navigate, until, e, shot, dispose, key } =
  await openDesk("set-history-view");
const fixture =
  mock +
  `
window.q=s=>document.querySelector(s);
window.item=k=>q('[data-id="'+k+'"]');
window.fixtureName="take-1770000000000-1234";
const channels=snap.view.board.decks;
channels[0].playing=true;
for(const channel of channels.slice(1))channel.playing=false;
window.finishCalls=[];
const take={name:fixtureName,folder:"Takes",favorite:null,info:{frames:48000*340,started:1770000000000,replay:false,wav:true,actor:"solo"},
passages:[{side:0,id:id(0),start:0,end:48000*40,bars:23},{side:1,id:id(1),start:48000*37,end:48000*37.5,bars:0.3},{side:2,id:id(2),start:48000*40,end:48000*200,bars:110},{side:0,id:id(0),start:48000*210,end:48000*300,bars:45}]};
let saved=ask.has("saved");
if(!saved){
snap.recordings.active=fixtureName;snap.recordings.started=take.info.started;
snap.record=[48000*330,false,true,false,0];
}
const native=window.__TAURI_INTERNALS__.invoke;
window.__TAURI_INTERNALS__.invoke=async(cmd,p)=>{
  const r=p?.req;
  if(cmd==="request"&&r){
    if(r.cmd==="stop"&&r.finishSet){
      finishCalls.push(r);
      saved=true;
      snap.record=null;
      snap.recordings.active=null;
      snap.token++;
      return {saved:fixtureName};
    }
    if(r.cmd==="takes")return saved?[take]:[];
    if(r.cmd==="recordings"&&r.action==="passages")return saved?take:null;
  }
  return native(cmd,p);
};
window.currentTab=ask.get("case");
`;
async function press(id) {
  await until('!!item("' + id + '")&&!item("' + id + '").disabled');
  await e('item("' + id + '").click()');
}
const history = '[data-pick="history"]';
async function openHistory() {
  await until("!!q('" + history + "')");
  await e(
    "if(q('" +
      history +
      "').getAttribute('aria-pressed')!=='true')q('" +
      history +
      "').click();true",
  );
}
try {
  await install(fixture);
  await navigate("library=28&case=live");
  await until("window.currentTab==='live'&&!!item('toolbar-performance')");
  await press("toolbar-performance");
  await press("end-set");
  await until('!!item("end-confirm")');
  await key("Escape");
  await until('!item("end-confirm")');
  assert.equal(await e("finishCalls.length"), 0);
  await press("end-set");
  await press("end-confirm");
  // The same window saves the set and leads to its summary.
  await until("!!q('.reviewTracks li')");
  assert.equal(await e("finishCalls.length"), 1);
  assert.equal(
    await e(
      "finishCalls[0].key===fixtureName && finishCalls[0].arm && snap.view.board.decks[0].playing",
    ),
    true,
  );
  const count = () => e("document.querySelectorAll('.reviewTracks li').length");
  assert.equal(await count(), 2);
  // The first track came back. It is listed once until repeats are wanted.
  await shot("one-per-track");
  await press("repeated-tracks");
  await until("document.querySelectorAll('.reviewTracks li').length===3");
  await shot("repeats");
  await press("repeated-tracks");
  await until("document.querySelectorAll('.reviewTracks li').length===2");
  await e("q('.reviewTracks .tracklistHeading button').click()");
  await until("document.querySelectorAll('.reviewTracks li').length===3");
  await e("q('.reviewTracks li:nth-child(2) input').click()");
  await press("verify-set");
  await until("!!q('.reviewTracks .tracklistHeading b')");
  await press("rename-take-1770000000000-1234");
  await e(`const field=q('.audioTracklist input[type=text],.audioTracklist input:not([type])');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(field,'Summer set');
    field.dispatchEvent(new Event('input',{bubbles:true}))`);
  await key("Enter");
  await until("q('.audioTracklist').innerText.includes('Summer set')");
  await shot("confirmed");
  await key("Escape");
  await until("!q('dialog[open]')");
  await openHistory();
  await until("!!q('[data-source^=\"set:\"]')");
  assert.match(
    await e("q('[data-source^=\"set:\"]').textContent"),
    /Summer set/,
  );
  await e("q('[data-source^=\"set:\"]').click()");
  await until("document.querySelectorAll('.current .song').length===3");
  await shot("set-list");
  await e("q('[data-source^=\"session:\"]').click()");
  await until("document.querySelectorAll('.current .song').length===1");
  await e(
    "document.querySelectorAll('.current [data-source^=\"session:\"]')[1].click()",
  );
  await until("document.querySelectorAll('.current .song').length===4");
  assert.equal(await e("snap.view.board.decks[0].playing"), true);
  await navigate("library=28&case=again&saved");
  await until("window.currentTab==='again'&&!!item('takes')");
  await press("takes");
  await until(
    "!!q('.recordingList')&&q('.recordingList').innerText.includes('Summer set')",
  );
  await press("takes-Sets");
  await until("!!q('.recordingRow')");
  await press("takes-All");
  await press("mark-take-1770000000000-1234");
  await until(
    "!!item('mark-take-1770000000000-1234')&&item('mark-take-1770000000000-1234').getAttribute('aria-pressed')==='false'",
  );
  await press("mark-take-1770000000000-1234");
  await key("Escape");
  await openHistory();
  await until(
    "!!q('[data-source^=\"set:\"]')&&document.querySelectorAll('.current [data-source^=\"session:\"]').length>=2",
  );
  await shot("sessions");
} finally {
  await dispose();
}
