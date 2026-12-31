// Group loads on a desk that can eject, load, start and join late. Playheads
// follow a real clock. Any step can be told to fail.
import assert from "node:assert/strict";
import console from "node:console";
import { setTimeout as delay } from "node:timers/promises";
import { openDesk } from "./view-fixture.mjs";
import { scene, chatControls } from "./assistant-fixture.mjs";

const desk = await openDesk("assistant-group");
const { install, e, until, shot, dispose, edge } = desk;
const { q, click, send, done, confirm, boot, open, choose } =
  chatControls(desk);
const setup =
  scene +
  `
{
  const hz=48000, beat=60*hz/174, board=snap.view.board, decks=board.decks;
  const rate=window.rate=Number(ask.get("rate")??10);
  catalog.private_tracks=[];
  snap.room.online=true;
  board.tempo_master=null;
  // Four tracks for the drop. The third has 8 beats before its drop, not 64.
  const quad=window.quad=[10,11,12,13].map(i=>songs[i]);
  const lead=[192,128,8,64];
  quad.forEach((t,i)=>{
    const drop=lead[i]*beat,bpm=i===2&&ask.has("half")?87:174;
    t.title=["Quad One","Quad Two","Quad Short","Quad Four"][i];
    t.primary_drop=drop;
    t.marks={bpm,grid:0,cue:0,drop};
    t.phrases=[{at:drop,kind:"drop",origin:"manual"}];
  });
  if(ask.has("nopath"))songs[1].path="";
  songs[14].title="Quad No Drop";songs[14].marks={bpm:174,grid:0,cue:0,drop:0};songs[14].phrases=[];songs[14].primary_drop=null;
  window.log=[];
  window.fail="";
  window.starts={};
  const start=(d,side)=>{d.playing=true;d.starts=(d.starts??0)+1;starts[side]=performance.now();};
  let last=performance.now();
  setInterval(()=>{
    const now=performance.now(),n=(now-last)*hz/1000*rate;last=now;
    for(const d of decks)if(d.playing)d.pos+=n;
    snap.token++;
  },20);
  window.ahead=()=>decks.slice(0,4).map((d,i)=>d.playing?Math.round((d.marks.drop-d.pos)/beat*100)/100:null);
  const api=window.__TAURI_INTERNALS__,original=api.invoke;
  api.invoke=async(cmd,a)=>{
    const r=a?.req;
    if(cmd!=="request")return original(cmd,a);
    if(r.cmd==="control"&&r.change.op==="select"){
      log.push("load"+(r.change.side+1));
      if(fail==="load"+(r.change.side+1)){
        // As the desk does it: the deck names the track but never gets sound.
        const d=decks[r.change.side];
        Object.assign(d,{id:r.change.id,rev:d.rev+1,length:0,pos:0});
        snap.room.loading_error[r.change.side]=[d.id,d.rev,"Could not read the file"];
        snap.token++;
        return null;
      }
      if(fail==="hang"+(r.change.side+1))return null;
      if(fail==="silent"+(r.change.side+1)){fail="";throw "Not accepted";}
      const answer=await original(cmd,a);
      Object.assign(decks[r.change.side],{playing:false,starts:0,fader:1,low:1,pitch:0,sync:false,length:hz*300});
      return answer;
    }
    if(r.cmd==="play_all"){
      if(fail==="start")throw "Not now";
      log.push("start"+r.decks.map(([side])=>side+1).join(""));
      writes.push(r);
      for(const [side,id,rev] of r.decks){
        const d=decks[side];
        if(d.id!==id||d.rev!==rev)throw Error("Stale start");
        start(d,side);
      }
      return null;
    }
    if(r.op!=="assistant_moves")return original(cmd,a);
    writes.push(r);
    log.push(r.actions.map(x=>x.op+(x.side+1)).join("+"));
    for(const m of r.actions){
      const d=decks[m.side];
      if(!r.approved||d.id!==m.id||d.rev!==m.rev||d.playing!==m.expected_playing)throw Error("Stale edit");
      if(m.op==="unload"){
        if(d.playing)throw Error("Still playing");
        Object.assign(d,{id:blank,rev:d.rev+1,length:0,pos:0,starts:0,marks:{bpm:120,grid:0,cue:0,drop:0}});
      } else if(m.op==="pause")d.playing=false;
      else if(m.op==="seek")d.pos=m.value;
      else if(m.op==="align_point"){
        const ref=decks[m.align.leader];
        if(!ref.playing||ref.pos>=m.align.at||!m.expected_mix)throw Error("Choose upcoming cues");
        const pos=m.value-(m.align.at-ref.pos);
        if(pos<0)throw Error("Choose a later point on this deck");
        d.pos=pos;start(d,m.side);
      } else d[m.op]=m.value;
    }
    snap.token++;
    return {ok:true,results:r.actions.map(()=>({accepted:true}))};
  };
}
`;
const end = 'final("End of test")';
const find = 'tool("search",{query:"Quad",limit:8}),';
const refs = async (...titles) => {
  const rows = await e(
    "asked.findLast(a=>a.context.results.some(r=>r.tool==='search')).context.results.find(r=>r.tool==='search').result.rows.map(r=>[r.title,r.id])",
  );
  return titles.map((t) => rows.find(([title]) => title === t)[1]);
};
const result = () => e("asked.at(-1).context.results.at(-1).result");
let n = 0;
async function prepare(state = "", query = "") {
  await boot("member=group-" + ++n + "&decks=4" + query);
  await e(
    `{const decks=snap.view.board.decks;const empty=(...l)=>l.forEach(i=>Object.assign(decks[i],{id:blank,length:0,pos:0,playing:false}));${state};snap.token++;0}`,
  );
  await open();
  await choose("auto");
  await ask("find them", find);
}
async function ask(question, steps) {
  await e("log.length=0;0");
  await send(question, steps + end);
  await done("End of test");
  await until(
    '!document.querySelector(".askStatus")&&!!document.querySelector(".askPanel form button:disabled")',
    20000,
  );
  return e("log");
}
const loadCall = async (titles, args) =>
  `${find}tool("load",${JSON.stringify({ tracks: await refs(...titles), ...args })}),`;
const quad = ["Quad One", "Quad Two", "Quad Short", "Quad Four"];
const drop = { phrasesBeforeDrop: 1, playTogether: true };
const board = () =>
  e("snap.view.board.decks.slice(0,4).map(d=>d.id===blank?null:d.id)");

try {
  await install(setup);
  // The request that emptied four decks. Now: one call, checked first.
  await prepare("decks.slice(0,4).forEach((d,i)=>d.pos=48000*(30+i))");
  const before = await board();
  assert.ok(before.every(Boolean));
  let log = await ask(
    "quad drop these four",
    await loadCall(quad, { ...drop, replace: true }),
  );
  assert.deepEqual(log.slice(0, 5), [
    "unload1+unload2+unload3+unload4",
    "load1",
    "load2",
    "load3",
    "load4",
  ]);
  assert.match(log[5], /^seek/);
  assert.deepEqual(log.slice(6), ["start124", "align_point3"]);
  const ok = await result();
  assert.equal(ok.error, undefined, ok.error);
  assert.equal(ok.leadInBeats, 64);
  assert.match(ok.late, /deck 3 joined 56 beats later/);
  // Every drop is the same distance away, the short one included.
  const ahead = await e("ahead()");
  assert.ok(
    ahead.every((x) => x !== null && Math.abs(x - ahead[0]) < 0.05),
    JSON.stringify(ahead),
  );
  assert.ok(
    ok.timing.every((t) => Math.abs(t.laterThanFirstBeats) < 0.05),
    JSON.stringify(ok.timing),
  );
  await shot("quad-drop");

  // A half-time track on the first deck joins after its own beats: 60 at
  // 87 BPM, not at the tempo of the deck that already plays.
  await prepare("empty(0,1)", "&half");
  await e(
    `window.steps=[];new MutationObserver(()=>steps.push(document.querySelector(".askStatus")?.innerText)).observe(document.body,{subtree:true,childList:true,characterData:true});0`,
  );
  log = await ask(
    "start both",
    await loadCall(["Quad Short", "Quad One"], { decks: [1, 2], ...drop }),
  );
  assert.deepEqual(log.slice(-2), ["start2", "align_point1"]);
  assert.match(await e("steps.join()"), /Deck 1 joins in 42 s/);

  // A plan that can't work changes nothing.
  await prepare();
  const kept = await board();
  for (const [titles, args, reason] of [
    [
      ["Quad One", "Quad No Drop"],
      { ...drop, replace: true },
      /Quad No Drop.*has no drop.*Nothing was changed/,
    ],
    [quad, drop, /Not enough free decks.*replace:true.*Nothing was changed/],
    [
      ["Quad One"],
      { decks: [2] },
      /track on deck 2.*replace:true.*Nothing was changed/,
    ],
  ]) {
    log = await ask("try", await loadCall(titles, args));
    assert.deepEqual(log, [], String(reason));
    assert.match((await result()).error, reason);
    assert.deepEqual(await board(), kept);
  }
  // Music that is playing needs its own yes.
  await e("snap.view.board.decks[1].playing=true;snap.token++;0");
  await delay(120);
  log = await ask(
    "replace deck 2",
    await loadCall(["Quad One"], { decks: [2], replace: true }),
  );
  assert.deepEqual(log, []);
  assert.match((await result()).error, /deck 2 still playing.*Ask the DJ/i);
  log = await ask(
    "yes stop it",
    await loadCall(["Quad One"], {
      decks: [2],
      replace: true,
      replacePlaying: true,
    }),
  );
  assert.deepEqual(log, ["pause2+unload2", "load2"]);

  // The prompt names the track that stops.
  await prepare();
  await choose("ask");
  await e("snap.view.board.decks[1].playing=true;snap.token++;0");
  await delay(120);
  await send(
    "replace deck 2",
    (await loadCall(["Quad One"], {
      decks: [2],
      replace: true,
      replacePlaying: true,
    })) + end,
  );
  await until("!!" + q(confirm));
  const stops = await e(q(".askConfirm") + ".innerText");
  assert.match(stops, /Quad One.* · stops Calibration Two/);
  assert.match(stops, /Run now/);
  await click(".askConfirm button");
  await done("Cancelled");

  // Stop during the load names a track that can't go back.
  await prepare("", "&nopath");
  await e('fail="hang2";log.length=0;0');
  await send(
    "replace deck 2",
    (await loadCall(["Quad One"], { decks: [2], replace: true })) + end,
  );
  await until('log.includes("load2")');
  await click(".askStatus button");
  await done("Ejected Calibration Two / A second test artist from deck 2");

  // A file that fails to load: the old tracks come back where they were.
  await prepare("decks.slice(0,4).forEach((d,i)=>d.pos=48000*(30+i))");
  const originals = await board();
  await e('fail="load3";0');
  await ask("quad drop", await loadCall(quad, { ...drop, replace: true }));
  const failed = await result();
  assert.match(failed.error, /previous tracks are back on decks/);
  const now = await board();
  assert.deepEqual(
    [now[0], now[1], now[3]],
    [originals[0], originals[1], originals[3]],
  );
  assert.match(failed.error, /Could not put the previous track back on deck 3/);
  assert.deepEqual(
    await e("[0,1,3].map(i=>Math.round(snap.view.board.decks[i].pos/48000))"),
    [30, 31, 33],
  );
  assert.equal(await e("snap.view.board.decks.some(d=>d.playing)"), false);

  // Neither does a load the desk never took up keep Ask waiting.
  await prepare();
  await e('fail="silent2";0');
  const asked = Date.now();
  await ask(
    "load two",
    await loadCall(["Quad One"], { decks: [2], replace: true }),
  );
  assert.ok(Date.now() - asked < 9000);
  assert.match(
    (await result()).error,
    /Quad One.*did not load.*previous tracks are back on deck 2/,
  );

  // The same group on decks that already hold the tracks.
  await prepare("empty(0,1,2,3)");
  await ask("load them", await loadCall(quad, {}));
  assert.equal((await result()).error, undefined);
  log = await ask(
    "drop them together",
    'tool("drops",{action:"start",decks:[1,2,3,4],phrasesBeforeDrop:1}),',
  );
  assert.deepEqual(log.slice(-2), ["start124", "align_point3"]);
  assert.ok(
    (await result()).timing.every(
      (t) => Math.abs(t.laterThanFirstBeats) < 0.05,
    ),
  );
  // Cueing has one start for all, so it uses the lead they share.
  log = await ask("cue them", 'tool("drops",{action:"cue",decks:[1,2,3,4]}),');
  assert.equal(log[0], "pause1+pause2+pause3+pause4");
  assert.equal((await result()).leadInBeats, 8);
  assert.deepEqual(
    await e(
      "snap.view.board.decks.slice(0,4).map(d=>Math.round((d.marks.drop-d.pos)/(60*48000/174)))",
    ),
    [8, 8, 8, 8],
  );

  // One control call for several decks, and one frame for several starts.
  log = await ask(
    "clear all four",
    'tool("control",{decks:[1,2,3,4],action:"fader",value:0.5}),tool("control",{decks:[2,3],action:"play"}),',
  );
  assert.deepEqual(log, ["fader1+fader2+fader3+fader4", "start23"]);
  log = await ask(
    "eject the paused ones",
    'tool("control",{decks:[1,2,4],action:"unload"}),tool("control",{decks:[1,4],action:"unload"}),',
  );
  assert.match(
    (await e("asked.at(-1).context.results[0].result")).error,
    /Pause/,
  );
  assert.deepEqual(log, ["unload1+unload4"]);
  assert.deepEqual(
    (await board()).map((id) => !!id),
    [false, true, true, false],
  );

  // Ask every time shows what goes and who joins late, then asks once.
  await prepare();
  await choose("ask");
  await send(
    "quad drop",
    (await loadCall(quad, { ...drop, replace: true })) + end,
  );
  await until("!!" + q(confirm));
  const prompt = await e(q(".askConfirm") + ".innerText");
  assert.match(prompt, /Quad Short.*joins 56 beats later.*replaces/);
  const held = await board();
  await click(".askConfirm button");
  await done("Cancelled");
  assert.deepEqual(await board(), held);

  // Live says why it can't run, and the note leaves with the next request.
  await prepare();
  await e("joinRoom();snap.token++;0");
  await delay(300);
  await click("[data-id=assistant-live]");
  await until('!!document.querySelector(".askLive")');
  assert.match(
    await e(q(".askLive") + ".innerText"),
    /need a solo desk\. Leave the room first/,
  );
  await send("hello", end);
  await done("End of test");
  assert.equal(await e('!!document.querySelector(".askLive")'), false);

  // No reply, then "just try": the next request knows what was meant.
  await prepare();
  await send("quad drop the quad tracks", "");
  await done("No further actions were sent");
  await send("what just try", end);
  await done("End of test");
  assert.deepEqual(await e("asked.at(-1).context.unfinished.requests"), [
    "quad drop the quad tracks",
  ]);
  console.log(
    "Checked plans, late joins, restored decks, playing decks, group controls and retries passed.",
  );
} catch (error) {
  console.log(
    await e(
      '[window.log,window.asked?.at(-1)?.context?.results?.at(-1)?.result,document.querySelector(".askPanel")?.innerText.slice(-430)]',
    ).catch(String),
  );
  console.log(edge.logs.slice(-5));
  await shot("assistant-group-failure").catch(() => {});
  throw error;
} finally {
  await dispose();
}
