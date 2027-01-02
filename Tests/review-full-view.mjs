// Exercise the real Review panel with a long mix and an old, very short trim.
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { mock } from "./fake-desk.mjs";
import { openDesk } from "./view-fixture.mjs";

const { install, navigate, until, e, shot, size, dispose, edge } =
  await openDesk("review-full");
const fixture =
  mock +
  `
window.q=s=>document.querySelector(s);
window.item=name=>q('[data-id="'+name+'"]');
const hz=48000,count=185;
const name="take-1770700000000-beef";
const info={frames:count*80*hz,actor:"solo",replay:true,wav:true,started:1770700000000};
const passages=Array.from({length:count},(_,i)=>({side:i%4,id:id(i%30),start:i*80*hz,end:Math.min(info.frames,(i*80+100)*hz),bars:52}));
const events=passages.map((p,i)=>({seq:i,at:p.start,who:"solo",change:{op:"fader",value:1,side:p.side}}));
const take={name,info,passages,events,moments:[],favorite:null,folder:"Takes",complete:true};
window.original=JSON.stringify([{name,frames:info.frames,start:3210*hz,end:3214*hz,mode:"Performance",gap:10,edge:30,minimum:16,accepted:[],pairs:[]}]);
window.storageKey="selecta-reviewed-sets-v1";
localStorage.setItem(storageKey,original);
const native=window.__TAURI_INTERNALS__.invoke;
window.rangeActions=[];
window.__TAURI_INTERNALS__.invoke=async(cmd,args)=>{
 const req=args?.req;
 if(cmd==="request"&&req){
  if(req.cmd==="takes")return [take];
  if(req.cmd==="recordings"&&req.action==="passages")return take;
  if(req.cmd==="review"){
   snap.review={key:name,cursor:0,seeks:0,playing:false,inspect:{sound:snap.view.board,displayed:null,row:snap.view,last:events[0]}};
   snap.token++;return take;
  }
  if(req.cmd==="review_range"){rangeActions.push(req);return null}
  if(req.cmd==="seek"){snap.review.cursor=req.at;snap.review.seeks++;snap.token++;return null}
 }
 return native(cmd,args);
};
`;
async function press(key) {
  await until('!!item("' + key + '")&&!item("' + key + '").disabled');
  await e('item("' + key + '").click()');
}
try {
  await install(fixture);
  await size(1680, 1000);
  await navigate("library=45");
  await until("!!window.item");
  await press("takes");
  await press("open-take-1770700000000-beef");
  await until('!!q(".reviewTracks li")');
  const count = 'document.querySelectorAll(".reviewTracks li").length';
  // Each track once, with its repeats one press away.
  assert.equal(await e(count), 30);
  await press("repeated-tracks");
  await until(count + "===185");
  assert.equal(
    await e('document.querySelectorAll(".audit details[open]").length'),
    0,
  );
  assert.equal(
    (await e('document.querySelectorAll(".passages button").length')) <= 10,
    true,
  );
  await until("rangeActions.length>0");
  assert.equal(await e("rangeActions.at(-1).start"), 0);
  for (const [w, h] of [
    [1680, 1000],
    [1366, 768],
    [2560, 1080],
  ]) {
    await size(w, h);
    await delay(150);
    const layout = await e(`(()=>{
    const c=q(".timeline"),l=q(".reviewTracks ol"),a=item("verify-set").getBoundingClientRect();
    return {overflow:c.scrollWidth-c.clientWidth, height:l.clientHeight,visible:a.bottom<=c.getBoundingClientRect().bottom+1,rows:l.scrollHeight>l.clientHeight};
  })()`);
    console.log(w, layout);
    await shot("review-" + w);
    assert.ok(
      layout.overflow <= 1 &&
        layout.height >= 52 &&
        layout.rows &&
        layout.visible,
    );
  }
  await press("expand-review");
  await until('q(".reviewTracks ol").clientHeight>innerHeight*.55');
  await shot("expanded");
  await press("expand-review");
  await press("saved-range");
  await until(count + "===2");
  assert.equal(await e("localStorage[storageKey]===original"), true);
  await press("full-range");
  await until(count + "===185");
  await press("entry-details");
  await until('!!item("deck-entry")');
  await e(
    'item("deck-entry").value="2";item("deck-entry").dispatchEvent(new Event("change",{bubbles:true}))',
  );
  await until("snap.review.cursor===720*48000");
  await e(
    'for(const s of document.querySelectorAll(".audit details"))s.open=true;true',
  );
  await shot("review-inspect");
  await e('q(".reviewTracks li:last-child button").click()');
  await until("snap.review.cursor===184*80*48000");
  assert.equal(await e("localStorage[storageKey]===original"), true);
  await press("verify-set");
  await until('!!q(".reviewTracks .tracklistHeading b")');
  assert.equal(
    await e("JSON.parse(localStorage[storageKey])[0].verified.length"),
    185,
  );
  assert.deepEqual(edge.logs, []);
  console.log(
    "Full and saved ranges, deck entries, navigation and explicit confirmation passed.",
  );
} finally {
  await dispose();
}
