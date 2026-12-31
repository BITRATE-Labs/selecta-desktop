// The Beatport window's list while an account's playlists arrive, in the real
// UI with a fake backend in headless Edge. Every title is generated and
// nothing reaches Beatport. Run `npm run build` first.
// Usage: node Tests/beatport-list-view.mjs [png folder] [dist folder]
import console from "node:console";
import process from "node:process";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { viewFixture, viewport, waitForDesk } from "./view-fixture.mjs";
import { mock } from "./fake-desk.mjs";
const suite = viewFixture("beatport", process.argv[2]);

// 60 playlists of 50 tracks. Titles are shuffled, so every playlist lands all
// over the sorted list. `step` is how far the desk has read them.
const account = `
const word=(i)=>String.fromCharCode(65+i%26)+"mber Relay";
const track=(i)=>({id:String(7000000+i),title:word(i*17+(i>>3))+" "+(i*7919%3000)+" (Original Mix)",artist:"Artist "+i%211,label:"",isrc:"",key:"4A",bpm:174,seconds:300});
const reads=[0,8,20,34,47,60];
window.step=+(ask.get("step")??1);
window.sync={};window.asked=[];window.downloads=[];
const status=()=>({account:{signed:!ask.has("out"),signing:false,configured:true,lab:false},sync:{running:step<5,done:reads[step],total:60,problems:[],skipped:0,requests:0,waiting:null,stopped:null,synced:step<5?null:1.7e9,...sync},scan:null,folder:"",purchases:null,waiting:[],task:{active:false,checking:false,cancelling:false,bytes:0,current:"",title:"",total:0,complete:0,skipped:0,errors:[]}});
window.first=new Set();
const sets=()=>Object.fromEntries(Array.from({length:60},(_,p)=>{const key="bp-playlist-"+(500+p),read=p<reads[step]||first.has(p);return [key,{key,name:"Set "+String(p).padStart(2,"0"),items:read?Array.from({length:50},(_,k)=>track(p*50+k)):[],...(read?{listed:50}:{})}];}));
const files=()=>ask.has("owned")?Array.from({length:+ask.get("owned")},(_,i)=>{const t=track(i*7);return {...songs[0],id:(i+99).toString(16).padStart(64,"0"),title:t.title,artist:t.artist,path:"C:\\\\Music\\\\"+t.id+"_"+i+".aiff",meta:{TotalTime:"300",...(i%2?{}:{BeatportQuality:"AAC 256"})}};}):[];
const before=window.__TAURI_INTERNALS__.invoke;
window.loads=0;window.catalogRequests=[];
window.__TAURI_INTERNALS__.invoke=async(cmd,a)=>{
 const q=a?.req;
 if(cmd!=="request")return before(cmd,a);
 if(q.cmd==="features"&&ask.has("catalog"))return {kind:"release",on:{beatport_signin:true},list:[]};
 if(q.cmd==="xml")throw "The database is locked";
 if(q.cmd==="library"){loads++;return {songs:files(),demos:[],root:"",qa:"",generation:snap.generation,discovery:ask.has("failed")?{personal:true,database:true,files:[]}:undefined,catalog:{local:{},jumps:[],playlists:[],beatport:{pinned:{},files:{},sets:sets()}}};}
 if(q.cmd==="beatport"){
  if(q.op==="status")return status();
  if(q.op==="parse"){
   catalogRequests.push([q.op,q.text]);
   if(q.text==="7000004")return new Promise(done=>window.finishParse=()=>done({kind:"track",id:q.text}));
   return {kind:"track",id:q.text};
  }
  if(q.op==="search"){catalogRequests.push([q.op,q.q,q.page]);return {rows:[track(6000+q.page)],more:q.page===1};}
  if(q.op==="playlists")return {rows:[{id:"901",name:"Online list",count:2}],more:false};
  if(q.op==="tracks"){catalogRequests.push([q.op,q.kind,q.track]);return {rows:[track(10),track(10)],more:false};}
  if(q.op==="download"){downloads.push(q.tracks.length);return null;}
  if(q.op==="read_first"){asked.push(q.track);if(!ask.has("stuck"))setTimeout(()=>{first.add(q.track-500);snap.generation++},300);return null;}
  if(q.op==="music_status")return {roots:[],prefer:true,matches:0,compared:0,progress:{phase:"ready",total:0,done:0,checked:0,reused:0,unreadable:0,offline:[],error:"",run:1}};
  return null;
 }
 return before(cmd,a);
};
window.advance=()=>{step++;snap.generation++;};
window.mark=()=>{document.querySelectorAll("[data-bp-track]").forEach((x)=>x.old=true)};
window.look=()=>{
 const area=document.querySelector(".bpRows"),rows=[...area?.children??[]],top=area?.getBoundingClientRect().top;
 const y=(x)=>x&&Math.round(x.getBoundingClientRect().top-top);
 const text=(q)=>document.querySelector(q)?.textContent;
 const picked=area?.querySelector('[aria-pressed="true"]'),seen=rows.find((x)=>x.getBoundingClientRect().bottom>top+2),a=document.activeElement;
 return {ids:rows.map((x)=>x.dataset.bpTrack),kept:rows.filter((x)=>x.old).length,scroll:Math.round(area?.scrollTop),seen:seen?.dataset.bpTrack,seenAt:y(seen),picked:picked?.dataset.bpTrack,pickedAt:y(picked),focus:a?.dataset?.bpTrack??null,detail:text(".bpDetail h3"),all:text('[data-id="bp-filter-All"] small'),pager:text(".bpPager span"),reading:text('[data-id="bp-reading"]'),hint:text('[data-id="bp-local-hint"]'),batch:text('[data-id="bp-batch"]')?.trim()};
};
`;
const failures = [];
let checks = 0;
const same = (what, actual, expected) => {
  checks++;
  try {
    assert.deepEqual(actual, expected);
  } catch (e) {
    failures.push(what + ": " + e.message.split("\n").slice(0, 12).join(" "));
  }
};
const server = await suite.serve(process.argv[3]);
let edge;
const stop = () => edge?.close();
process.on("exit", stop);
try {
  edge = await suite.open();
  const { call, evaluate: e, shot } = edge.page;
  await call("Page.enable");
  await call("Emulation.setFocusEmulationEnabled", { enabled: true });
  await call("Page.addScriptToEvaluateOnNewDocument", {
    source: mock + account,
  });
  await viewport(call, 1440, 900);
  const until = waitForDesk(edge);
  const press = async (q) => {
    await until(`!!document.querySelector(${JSON.stringify(q)})`);
    await e(`document.querySelector(${JSON.stringify(q)}).click()`);
  };
  const open = async (query = "") => {
    await call("Page.navigate", {
      url: `http://127.0.0.1:${server.address().port}/index.html?empty${query}`,
    });
    await press('[data-id="menu-Library"]');
    await press('[data-id="beatport-open"]');
    await until(`!!document.querySelector('[data-id="bp-tab-local"]')`);
    await delay(400);
  };
  const rows = () =>
    until(`document.querySelectorAll("[data-bp-track]").length>10`);
  const look = () => e("look()");
  const arrive = async () => {
    const n = await e("mark(),loads");
    await e("advance()");
    await until(`loads>${n}`);
    await delay(500);
    return look();
  };

  const nth = (n) => `document.querySelectorAll("[data-bp-track]")[${n}]`;
  for (const [name, act] of [
    ["nothing touched", "0"],
    ["scrolled", `document.querySelector(".bpRows").scrollTop=600`],
    ["row clicked", `${nth(20)}.focus();${nth(20)}.click()`],
    ["row focused by keyboard", `${nth(9)}.focus()`],
    ["page 3", "3"],
  ]) {
    await open();
    await rows();
    if (act === "3") {
      for (let i = 0; i < 2; i++) {
        await press('[aria-label="Next page"]');
        await delay(200);
      }
      await e(`document.querySelector(".bpRows").scrollTop=600`);
    } else await e(act);
    await delay(300);
    const before = await look();
    same(name + ": 48 rows", before.ids.length, 48);
    if (name === "row clicked") await shot("1-reading");
    for (const [n, all] of [
      [21, "1,000"],
      [35, "1,700"],
      [48, "2,350"],
    ]) {
      const now = await arrive();
      const { all: count, pager, reading, batch, ...rest } = now;
      const { ids, scroll, seen, seenAt, picked, pickedAt } = before;
      const { focus, detail } = before;
      same(`${name}, ${all} tracks`, rest, {
        ...{ ids, kept: 48, scroll, seen, seenAt, picked, pickedAt },
        ...{ focus, detail },
      });
      same(name + ": counts go on", count, all);
      same(name + ": download", batch, `Download ${all} files…`);
      same(name + ": pager", pager?.endsWith(" of " + all), true);
      same(name + ": line", reading, `Reading playlists ${n} of 60`);
      if (name === "row clicked" && n === 48) await shot("2-more-arrived");
    }
    // The last playlists. The line goes, the new rows come in, and what the
    // DJ looks at stays where it is.
    const done = await arrive();
    same(name + ": all tracks", done.all, "3,000");
    same(name + ": line gone", done.reading, undefined);
    same(name + ": new rows", done.ids.join() === before.ids.join(), false);
    same(name + ": all files", done.batch, "Download 3,000 files…");
    if (name === "row clicked") {
      await shot("3-finished");
      for (const key of ["picked", "pickedAt", "focus", "detail"])
        same(name + ", after: " + key, done[key], before[key]);
    }
    if (name === "scrolled" || name === "page 3")
      for (const key of ["seen", "seenAt", "scroll"])
        same(name + ", after: " + key, done[key], before[key]);
  }

  // The last playlists come in while the DJ is busy with one row.
  const finish = async (...acts) => {
    await open();
    await rows();
    for (const act of acts) {
      await e(act);
      await delay(200);
    }
    await e("step=4");
    const before = await look();
    return [before, await arrive()];
  };
  const type = (where, text) =>
    `(()=>{const i=document.querySelector(${JSON.stringify(where)});i.focus();Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(i,${JSON.stringify(text)});i.dispatchEvent(new Event("input",{bubbles:true}))})()`;
  let [before, after] = await finish(`${nth(3)}.click()`, `${nth(30)}.focus()`);
  same("another row focused", after.focus, before.focus);
  same("another row focused: place", after.seenAt, before.seenAt);
  same("another row focused: details", after.detail, before.detail);
  [before, after] = await finish(
    `${nth(3)}.focus();${nth(3)}.click()`,
    `document.querySelector(".bpRows").scrollTop=1200`,
  );
  same("selected, then scrolled on", after.seen, before.seen);
  same("selected, then scrolled on: place", after.seenAt, before.seenAt);
  same("selected, then scrolled on: details", after.detail, before.detail);
  // The first row's details open by themselves. Typing there keeps them.
  [before, after] = await finish(
    type('[data-id="bp-library-search"]', "Artist 17"),
    type(".bpDetail input", "my file"),
  );
  same("typing in the details", after.detail, before.detail);
  same(
    "the typed text",
    await e(`document.querySelector(".bpDetail input").value`),
    "my file",
  );

  // Turning a page brings in the rows read since, without going back.
  await open();
  await rows();
  for (const [width, height] of [
    [760, 400],
    [1440, 900],
  ]) {
    await viewport(call, width, height);
    const gap = await e(`(()=>{
      const account=document.querySelector("[data-id=bp-account]");
      const close=account.closest("dialog").querySelector(".modalDismiss");
      return close.getBoundingClientRect().left-account.getBoundingClientRect().right;
    })()`);
    assert.ok(gap >= 8, "Leave space between the account and Close");
  }
  const title = (n) => e(`${nth(n)}.querySelector("b").textContent`);
  const last = await title(47);
  await arrive();
  await press('[aria-label="Next page"]');
  await delay(200);
  const next = await title(0);
  const order = new Intl.Collator(undefined, { numeric: true }).compare;
  same("the next page goes on after the last row", order(last, next) < 0, true);

  // What the line says when Beatport asks for a pause, and after a stop.
  await e(`sync={waiting:4102444800}`);
  await until(`/^Beatport busy · resumes /.test(look().reading)`);
  await shot("4-waiting");
  await e(`sync={running:false,stopped:"Beatport busy · resumes in 15 min"}`);
  await until(`/^Stopped/.test(look().reading)`);
  same(
    "stopped",
    (await look()).reading,
    "Stopped at playlist 21 of 60 · Beatport busy · resumes in 15 min",
  );

  // Every name is there at once. Opening one asks for it first.
  await open("&step=0&stuck");
  await press('[data-id="bp-tab-lists"]');
  await until(`document.querySelectorAll("[data-local-bp-list]").length===48`);
  await shot("5-names");
  await press('[data-local-bp-list="bp-playlist-541"]');
  await until(
    `/Reading this playlist/.test(document.querySelector("dialog .emptyState")?.textContent)`,
  );
  same("asked for it", await e("asked"), ["541"]);
  await shot("6-opened");
  await e(`first.add(41);snap.generation++`);
  await rows();
  same("its rows", (await look()).ids.length, 48);
  same("its first row", (await look()).ids[0], "7002050");
  same(
    "one playlist can be downloaded",
    (await look()).batch,
    "Download 50 files…",
  );
  await shot("7-opened-read");

  // All read, nothing owned.
  await open("&step=5");
  await rows();
  const whole = "Download 3,000 files…";
  same("the whole library can be downloaded", (await look()).batch, whole);
  await press('[data-id="bp-batch"]');
  await until(`!!document.querySelector('[data-id="bp-batch-yes"]')`);
  same("it asks first", await e("downloads"), []);
  await shot("8-confirm");
  await e(`document.querySelector(".bpConfirm button").click()`);
  same("why zero", (await look()).hint, "No local songs");
  await press('[data-id="bp-filter-Need a file"]');
  await delay(200);
  same("also under Need a file", (await look()).batch, whole);
  await e(type('[data-id="bp-library-search"]', "Artist 17"));
  await delay(300);
  const found = await look();
  same(
    "a search can be downloaded",
    found.batch,
    `Download ${found.all} files…`,
  );
  await shot("9-search");

  // Files Selecta knows are found at once.
  await open("&step=5&owned=300");
  await rows();
  same(
    "on disk",
    await e(
      `document.querySelector('[data-id="bp-filter-On disk"] small').textContent`,
    ),
    "300",
  );
  same("no hint", (await look()).hint, undefined);
  await shot("10-owned");
  await open("&step=5&failed");
  await rows();
  same(
    "Rekordbox did not open",
    (await look()).hint,
    "Rekordbox library didn’t open",
  );
  await shot("11-rekordbox-failed");

  // A local lookup must not search online. Ignore its late answer if the
  // DJ types a different query before the desktop parser replies.
  await open("&step=1&catalog");
  await rows();
  const localSearch = '[data-id="bp-library-search"]';
  const enterLocal = async (id) => {
    await e(type(localSearch, id));
    await e(
      'document.querySelector("[data-id=bp-library-search]").dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true}))',
    );
  };
  await enterLocal("7000003");
  await until('look().picked==="7000003"&&look().ids.length===1');
  await enterLocal("7000004");
  await until('typeof finishParse==="function"');
  await e(type(localSearch, "Artist 17"));
  await e("finishParse()");
  await until('!!document.querySelector("[data-id=bp-tab-search]:enabled")');
  same(
    "a late answer preserves the new query",
    await e('document.querySelector("[data-id=bp-library-search]").value'),
    "Artist 17",
  );
  same("IDs only went to the parser", await e("catalogRequests"), [
    ["parse", "7000003"],
    ["parse", "7000004"],
  ]);

  await press("[data-id=bp-tab-search]");
  await until('!!document.querySelector(".bpSearch input")');
  await e(type(".bpSearch input", "Catalog query"));
  await press("[data-id=bp-search]:enabled");
  await until('look().picked==="7006001"');
  await press('.bpPager [aria-label="Next page"]:enabled');
  await until('look().picked==="7006002"');
  same(
    "catalog pages keep the submitted search",
    await e("catalogRequests.slice(-2)"),
    [
      ["search", "Catalog query", 1],
      ["search", "Catalog query", 2],
    ],
  );
  await press("[data-id=bp-tab-lists]:enabled");
  await press("[data-id=bp-account-lists]:enabled");
  await press('[data-bp-list="901"]');
  await until("look().ids.length===2");
  same("online list request", await e("catalogRequests.at(-1)"), [
    "tracks",
    "playlist",
    "901",
  ]);
  same("online duplicate rows", (await look()).ids, ["7000010", "7000010"]);
  await e('document.querySelectorAll("[data-bp-track]")[1].click()');
  await until(
    'document.querySelectorAll("[data-bp-track]")[1].getAttribute("aria-pressed")==="true"',
  );
  same(
    "only the selected occurrence is marked",
    await e(
      'document.querySelectorAll("[data-bp-track][aria-pressed=true]").length',
    ),
    1,
  );
  await press("[data-id=bp-back-to-lists]:enabled");
  await press("[data-id=bp-back-local]");
  await until('!!document.querySelector("[data-local-bp-list]")');
  same(
    "back to saved playlists",
    await e('document.querySelectorAll("[data-bp-list]").length'),
    0,
  );
  same("no page errors", edge.logs, []);
} finally {
  edge?.close();
  server.close();
  for (const f of failures) console.log("not ok " + f.slice(0, 400));
}
assert.equal(
  failures.length,
  0,
  `${failures.length} of ${checks} checks failed`,
);
console.log(`Beatport window · ${checks} checks while playlists arrive`);
