import assert from "node:assert/strict";
import console from "node:console";
import { mock } from "./fake-desk.mjs";
import { openDesk } from "./view-fixture.mjs";

const { install, navigate, until, e, shot, dispose } =
  await openDesk("room-history-view");
const sessions = '.current [data-source^="session:"]';
const tracks = ".current .song";
const fixture =
  mock +
  `
window.q=selector=>document.querySelector(selector);
window.all=selector=>Array.from(document.querySelectorAll(selector));
window.initialRoom=structuredClone(snap.room);
window.loadGuest=(id,title,side)=>{
 const channel=snap.view.board.decks[side];
 Object.assign(channel,{id,rev:channel.rev+1,length:48000*300,playing:true,owner:"dj-2"});
 snap.room.group.decks[side]={id,title,artist:"Test artist",key:"4A",frames:channel.length,
 cue:0,drop:0,focus:0,waiting:false,incomplete:false,failed:false,waiting_on:[],prepared:1,pages:1,source:"dj-2",available:[0,channel.length]};
 snap.token++;
};
window.leaveTestRoom=()=>{
 snap.room=structuredClone(initialRoom);
 for (const deck of snap.view.board.decks)deck.owner="solo";
 snap.token++;
};
window.enterTestRoom=()=>{
 joinRoom();
 snap.token++;
};
window.sampleIds=songs.map(s=>s.id);
window.firstTitle=songs[0].title;
window.histCase=ask.get("historyCase");
if(window.histCase==="room") {
  const copy = structuredClone(snap.view.board.decks);
  for(const deck of snap.view.board.decks) {deck.length=0;deck.id=blank;}
  window.firstLoad=()=>{snap.view.board.decks=copy;snap.token++;};
}
`;

async function open() {
  await until("!!q('[data-pick=history]')");
  await e(
    "if(q('[data-pick=history]').getAttribute('aria-pressed')!=='true')q('[data-pick=history]').click();true",
  );
  await until(`!!q('${sessions}')`);
}
try {
  await install(fixture);
  await navigate("library=28&historyCase=room");
  await open();
  assert.equal(await e(`all('${sessions}').length`), 1);
  const first = await e(`q('${sessions}').dataset.source`);
  assert.match(await e(`q('${sessions}').innerText`), /Current session/);
  await e(`q('${sessions}').click()`);
  await until(`all('${tracks}').length===0`);
  await e("firstLoad();true");
  assert.equal(await e(`q('${sessions}').dataset.source`), first);
  assert.equal(await e(`all('${sessions}').length`), 1);
  await until(`all('${tracks}').length===4`);
  await e("enterTestRoom();loadGuest('a'.repeat(64),'Guest example',1);true");
  await until(
    `all('${tracks}').some(row=>row.innerText.includes("Guest example")&&row.innerText.includes("Friend"))`,
  );
  await e("loadGuest(sampleIds[0],'Credit from the room',1);true");
  await until(`all('${tracks}').length===6`);
  await e("leaveTestRoom();true");
  await until("snap.room.role==='solo'&&!!q('[data-pick=history]')");
  await open();
  assert.equal(await e(`q('${sessions}').dataset.source`), first);
  assert.equal(await e(`all('${sessions}').length`), 1);
  await e(`q('${sessions}').click()`);
  await until(`all('${tracks}').length===6`);
  // The rows come first, then the names from the library and the room.
  await until(
    `all('${tracks}').some(row=>row.innerText.includes(firstTitle)&&row.innerText.includes("Friend"))`,
  );
  await shot("after-leaving");
  // Leaving while the database still opens drops the session, and the page
  // kept for Back can then hold the database closed to the next one.
  await until(`new Promise((done,fail)=>{
    const open=indexedDB.open("selecta-session-history");
    open.onerror=()=>fail(open.error);
    open.onsuccess=()=>{
      const saved=open.result.transaction("tracks").objectStore("tracks").get('${first}');
      saved.onsuccess=()=>{open.result.close();done(saved.result?.length===6);};
      saved.onerror=()=>fail(saved.error);
    };
  })`);
  await navigate("library=28&historyCase=reopen");
  await until("window.histCase==='reopen'");
  await open();
  await until(`all('${sessions}').some(row=>row.dataset.source==='${first}')`);
  assert.match(await e(`q('${sessions}').innerText`), /Current session/);
  assert.equal(
    await e(
      `all('${sessions}').filter(row=>row.innerText.includes("Current session")).length`,
    ),
    1,
  );
  assert.equal(await e(`all('${sessions}').length`), 2);
  await e(
    `all('${sessions}').find(row=>row.dataset.source==='${first}').click()`,
  );
  await until(`all('${tracks}').length===6`);
  await until(
    `all('${tracks}').some(row=>row.innerText.includes("Guest example")&&row.innerText.includes("Friend"))`,
  );
  await shot("history-reopened");
  console.log(
    "The session kept six loads across room changes, a guest credit, and the playable local copy after reload.",
  );
} finally {
  await dispose();
}
